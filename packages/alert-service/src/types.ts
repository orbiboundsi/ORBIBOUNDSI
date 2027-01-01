export interface AlertAsset { id: string; assetName: string; threshold: number }
export interface AlertConfig { webhookUrl?: string; emailRecipients: string[]; webhookEnabled: boolean; emailEnabled: boolean }

/** Evidence needed to render an alert. A full AnomalyResult is assignable to this shape. */
export interface AlertEvidence { riskScore: number; explanation: string }

export interface AlertEvent {
  asset: AlertAsset;
  result: AlertEvidence;
  sceneId: string;
  /** UTC calendar date (YYYY-MM-DD) of the satellite capture. One alert per field per UTC observation date. */
  observationDate: string;
  /** Capture age in hours at the time the alert is rendered. */
  observationAgeHours: number | null;
  triggeredAt: string;
}

export type EmailDeliveryStatus = 'pending' | 'sent' | 'failed' | 'skipped';

export interface EmailDeliveryOutcome { emailSent: boolean; emailError: string | null; emailMessageId: string | null }

export interface AlertWebhookState {
  webhookDelivered: boolean;
  webhookError: string | null;
}

export interface AlertSenderResult {
  webhookDelivered: boolean;
  emailSent: boolean;
  webhookError: string | null;
  emailError: string | null;
  /** Provider message ID returned by the mail server where available. */
  emailMessageId: string | null;
}

export interface AlertDeliveryResult {
  duplicate: boolean;
  webhookDelivered: boolean;
  emailSent: boolean;
  webhookError: string | null;
  emailError: string | null;
  emailMessageId: string | null;
  emailStatus: EmailDeliveryStatus | null;
  dedupeKey: string;
  alertId: string | null;
}

export interface AlertSender {
  /** Deliver the alert on every enabled channel (webhook and email). */
  send(event: AlertEvent, config: AlertConfig): Promise<AlertSenderResult>;
  /** Deliver only the email channel. Used for durable retries so a delivered webhook is not repeated. */
  sendEmail?(event: AlertEvent, config: AlertConfig): Promise<EmailDeliveryOutcome>;
}

export type AlertErrorCode = 'ALERT_WEBHOOK_TIMEOUT' | 'ALERT_WEBHOOK_FAILED' | 'ALERT_EMAIL_TIMEOUT' | 'ALERT_EMAIL_FAILED' | 'ALERT_CONFIG_INVALID' | 'ALERT_DUPLICATE' | 'ALERT_INVALID_OBSERVATION_DATE' | 'ALERT_DELIVERY_FENCED'
export class AlertError extends Error {
  public constructor(public readonly code: AlertErrorCode, message: string, public readonly cause?: unknown, public readonly webhookState?: AlertWebhookState) { super(message); this.name = 'AlertError'; }
}
