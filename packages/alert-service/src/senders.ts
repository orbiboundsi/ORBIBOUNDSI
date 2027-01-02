import { isIP } from 'node:net';
import nodemailer from 'nodemailer';
import { AlertError, type AlertConfig, type AlertEvent, type AlertSender, type EmailDeliveryOutcome } from './types.js';

function payload(event: AlertEvent): Record<string, unknown> {
  return { event: 'satellite_anomaly_detected', assetId: event.asset.id, assetName: event.asset.assetName, riskScore: event.result.riskScore, threshold: event.asset.threshold, sceneId: event.sceneId, observationDate: event.observationDate, observationAgeHours: event.observationAgeHours, explanation: event.result.explanation, triggeredAt: event.triggeredAt };
}

async function retry(operation: () => Promise<void>, attempts: number): Promise<void> {
  let last: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try { await operation(); return; } catch (error: unknown) { last = error; if (attempt + 1 < attempts) await new Promise<void>((resolve) => setTimeout(resolve, 250 * 2 ** attempt)); }
  }
  throw last;
}

function isBlockedIpv4(hostname: string): boolean {
  const octets = hostname.split('.').map((value) => Number(value));
  if (octets.length !== 4 || octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return false;
  const first = octets[0] ?? -1;
  const second = octets[1] ?? -1;
  return first === 0 || first === 10 || first === 127 || (first === 169 && second === 254) || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
}

function isBlockedHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/\.$/, '');
  if (normalized === 'localhost' || normalized.endsWith('.localhost') || normalized.endsWith('.local') || normalized.endsWith('.internal') || normalized === 'metadata.google.internal') return true;
  const ipVersion = isIP(normalized);
  if (ipVersion === 4) return isBlockedIpv4(normalized);
  if (ipVersion === 6) return normalized === '::1' || normalized === '::' || normalized.startsWith('fc') || normalized.startsWith('fd') || normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb');
  return false;
}

export function validateWebhookUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new AlertError('ALERT_CONFIG_INVALID', 'Webhook URL is invalid'); }
  if (url.protocol !== 'https:') throw new AlertError('ALERT_CONFIG_INVALID', 'Webhook URL must use HTTPS');
  if (url.username.length > 0 || url.password.length > 0) throw new AlertError('ALERT_CONFIG_INVALID', 'Webhook URL cannot include credentials');
  if (isBlockedHostname(url.hostname)) throw new AlertError('ALERT_CONFIG_INVALID', 'Webhook destination is not allowed');
  return url;
}

export function formatObservationAge(hours: number | null): string {
  if (hours === null || !Number.isFinite(hours)) return 'age not available';
  const safe = Math.max(0, hours);
  if (safe < 48) return `${safe.toFixed(1)} hours`;
  return `${(safe / 24).toFixed(1)} days (${safe.toFixed(1)} hours)`;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function buildAlertEmail(event: AlertEvent): { subject: string; text: string; html: string } {
  const age = formatObservationAge(event.observationAgeHours);
  const subject = `OrbiBound anomaly alert: ${event.asset.assetName} — observation ${event.observationDate} (${age} old)`;
  const text = [
    event.result.explanation,
    '',
    `Observation capture date (UTC): ${event.observationDate}`,
    `Data age at alert: ${age}`,
    `Risk score: ${event.result.riskScore}`,
    `Alert threshold: ${event.asset.threshold}`,
    `Satellite scene: ${event.sceneId}`,
    `Alert triggered: ${event.triggeredAt}`,
  ].join('\n');
  const html = `<p>${escapeHtml(event.result.explanation)}</p><p>Observation capture date (UTC): <strong>${escapeHtml(event.observationDate)}</strong><br>Data age at alert: <strong>${escapeHtml(age)}</strong></p><p>Risk score: <strong>${event.result.riskScore}</strong><br>Alert threshold: <strong>${event.asset.threshold}</strong></p><p>Satellite scene: ${escapeHtml(event.sceneId)}<br>Alert triggered: ${escapeHtml(event.triggeredAt)}</p>`;
  return { subject, text, html };
}

export class WebhookSender implements AlertSender {
  public async send(event: AlertEvent, config: AlertConfig): Promise<{ webhookDelivered: boolean; emailSent: boolean; webhookError: string | null; emailError: string | null; emailMessageId: string | null }> {
    let webhookDelivered = false;
    let webhookError: string | null = null;
    if (config.webhookEnabled) {
      if (config.webhookUrl === undefined) throw new AlertError('ALERT_CONFIG_INVALID', 'Webhook URL is required');
      const webhookUrl = validateWebhookUrl(config.webhookUrl);
      try {
        await retry(async () => {
          const response = await fetch(webhookUrl, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload(event)), signal: AbortSignal.timeout(10_000) });
          if (!response.ok) throw new AlertError('ALERT_WEBHOOK_FAILED', `Webhook returned HTTP ${response.status}`);
        }, 3);
        webhookDelivered = true;
      } catch (error: unknown) { webhookError = error instanceof Error ? error.message : 'Webhook delivery failed'; }
    }
    return { webhookDelivered, emailSent: false, webhookError, emailError: null, emailMessageId: null };
  }

  public async sendEmail(): Promise<EmailDeliveryOutcome> {
    return { emailSent: false, emailError: null, emailMessageId: null };
  }
}

export interface SmtpSettings { host: string; port: number; secure: boolean; user: string; password: string; from: string }

export class SmtpSender implements AlertSender {
  public constructor(private readonly settings: SmtpSettings) {}

  /**
   * One SMTP attempt per call. A failed attempt is recorded and retried later through the durable
   * alert email retry window instead of an immediate in-process loop. A timeout or connection drop
   * after the provider accepted the message is ambiguous: the message may have been delivered, and
   * a later retry may then deliver a second copy. Email delivery is therefore at-least-once.
   */
  public async sendEmail(event: AlertEvent, config: AlertConfig): Promise<EmailDeliveryOutcome> {
    if (!config.emailEnabled) return { emailSent: false, emailError: null, emailMessageId: null };
    if (config.emailRecipients.length === 0) throw new AlertError('ALERT_CONFIG_INVALID', 'Email recipients are required');
    const message = buildAlertEmail(event);
    try {
      const transport = nodemailer.createTransport({ host: this.settings.host, port: this.settings.port, secure: this.settings.secure, auth: { user: this.settings.user, pass: this.settings.password }, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 10_000 });
      const info = await transport.sendMail({ from: this.settings.from, to: config.emailRecipients, subject: message.subject, text: message.text, html: message.html });
      const messageId = typeof info.messageId === 'string' && info.messageId.length > 0 ? info.messageId : null;
      return { emailSent: true, emailError: null, emailMessageId: messageId };
    } catch (error: unknown) {
      return { emailSent: false, emailError: error instanceof Error ? error.message : 'Email delivery failed', emailMessageId: null };
    }
  }

  public async send(event: AlertEvent, config: AlertConfig): Promise<{ webhookDelivered: boolean; emailSent: boolean; webhookError: string | null; emailError: string | null; emailMessageId: string | null }> {
    const outcome = await this.sendEmail(event, config);
    return { webhookDelivered: false, emailSent: outcome.emailSent, webhookError: null, emailError: outcome.emailError, emailMessageId: outcome.emailMessageId };
  }
}
