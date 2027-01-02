import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AlertError } from '../src/types.js';
import { buildAlertEmail, formatObservationAge, validateWebhookUrl } from '../src/senders.js';

test('accepts a public HTTPS webhook URL', () => {
  assert.equal(validateWebhookUrl('https://hooks.example.test/events').hostname, 'hooks.example.test');
});

test('rejects non-HTTPS webhook URLs', () => {
  assert.throws(() => validateWebhookUrl('http://hooks.example.test/events'), (error: unknown) => error instanceof AlertError && error.code === 'ALERT_CONFIG_INVALID');
});

test('rejects local and private webhook destinations', () => {
  for (const url of ['https://localhost/hook', 'https://127.0.0.1/hook', 'https://10.0.0.4/hook', 'https://169.254.169.254/latest', 'https://service.internal/hook']) {
    assert.throws(() => validateWebhookUrl(url), (error: unknown) => error instanceof AlertError && error.code === 'ALERT_CONFIG_INVALID');
  }
});

test('rejects webhook credentials', () => {
  assert.throws(() => validateWebhookUrl('https://user:password@hooks.example.test/events'), (error: unknown) => error instanceof AlertError && error.code === 'ALERT_CONFIG_INVALID');
});

test('case 12: alert email includes the capture date and data age', () => {
  const email = buildAlertEmail({
    asset: { id: 'a1', assetName: 'North field', threshold: 75 },
    result: { riskScore: 86, explanation: 'NDVI decreased 20.0% from the clean-image baseline.' },
    sceneId: 'S2B_15TVG_20261218_0_L2A',
    observationDate: '2026-12-18',
    observationAgeHours: 30.5,
    triggeredAt: '2026-12-19T06:30:00.000Z',
  });
  assert.match(email.subject, /observation 2026-12-18/);
  assert.match(email.subject, /30\.5 hours old/);
  assert.match(email.text, /Observation capture date \(UTC\): 2026-12-18/);
  assert.match(email.text, /Data age at alert: 30\.5 hours/);
  assert.match(email.html, /2026-12-18/);
  assert.match(email.html, /30\.5 hours/);
});

test('formats observation age in days once it reaches two days', () => {
  assert.equal(formatObservationAge(5.25), '5.3 hours');
  assert.equal(formatObservationAge(50), '2.1 days (50.0 hours)');
  assert.equal(formatObservationAge(null), 'age not available');
});
