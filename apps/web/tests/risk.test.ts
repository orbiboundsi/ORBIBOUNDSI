import assert from 'node:assert/strict';
import { test } from 'node:test';
import { riskClass, riskLabel } from '../lib/risk';

test('maps high, watch, and low risk thresholds consistently', () => {
  assert.equal(riskClass(75), 'risk-high');
  assert.equal(riskLabel(75), 'High');
  assert.equal(riskClass(45), 'risk-watch');
  assert.equal(riskLabel(45), 'Watch');
  assert.equal(riskClass(44.9), 'risk-low');
  assert.equal(riskLabel(44.9), 'Low');
});
