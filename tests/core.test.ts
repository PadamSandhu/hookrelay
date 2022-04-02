import assert from 'assert';
import { suite } from 'uvu';
import {
  calculateBackoffDelayMs,
  parseRetryAfterMs
} from '../src/core/backoff';
import {
  evaluateCircuitAccess,
  isCircuitBreakerFailure,
  isRetryableHttpOutcome,
  recordCircuitOutcome
} from '../src/core/circuit-breaker';
import { computeAttemptDiff } from '../src/core/diff';
import {
  activeSecretsAt,
  parseSignatureHeader,
  signWebhookPayload,
  verifyWebhookSignature
} from '../src/core/signing';
import {
  isValidTopic,
  isValidTopicPattern,
  matchTopicPattern,
  matchesAnyTopicPattern
} from '../src/core/topic-matcher';
import { DeliveryAttempt, EndpointSecret, CircuitState } from '../src/shared/types';

const core = suite('core');

core('signs and verifies timestamped HMAC-SHA256 payloads', () => {
  const payload = JSON.stringify({ invoiceId: 'inv_4921', amountCents: 12900 });
  const secret = 'whsec_northstar_primary_9f18a4';
  const nowSec = 1700000000;

  const header = signWebhookPayload(payload, [secret], nowSec);
  const parsed = parseSignatureHeader(header);
  assert.strictEqual(parsed.timestampSec, nowSec);
  assert.strictEqual(parsed.v1Signatures.length, 1);

  const valid = verifyWebhookSignature({
    payload,
    header,
    secrets: [secret],
    nowSec: nowSec + 45
  });
  assert.strictEqual(valid.valid, true);
  assert.strictEqual(valid.matchedSecretIndex, 0);
  assert.strictEqual(valid.ageSec, 45);
});

core('supports dual-secret rotation within grace period', () => {
  const nowMs = 1700000000000;
  const secrets: EndpointSecret[] = [
    {
      id: 'sec_new',
      value: 'whsec_rotated_active_8812',
      createdAt: nowMs,
      expiresAt: null
    },
    {
      id: 'sec_old',
      value: 'whsec_previous_grace_4410',
      createdAt: nowMs - 86400000,
      expiresAt: nowMs + 3600000
    },
    {
      id: 'sec_expired',
      value: 'whsec_retired_0011',
      createdAt: nowMs - 172800000,
      expiresAt: nowMs - 1000
    }
  ];

  const active = activeSecretsAt(secrets, nowMs);
  assert.strictEqual(active.length, 2);

  const payload = '{"event":"payout.settled"}';
  const header = signWebhookPayload(payload, active, Math.floor(nowMs / 1000));
  assert.strictEqual(parseSignatureHeader(header).v1Signatures.length, 2);

  const verifiedOld = verifyWebhookSignature({
    payload,
    header,
    secrets: ['whsec_previous_grace_4410'],
    nowSec: Math.floor(nowMs / 1000) + 10
  });
  assert.strictEqual(verifiedOld.valid, true);

  const verifiedNew = verifyWebhookSignature({
    payload,
    header,
    secrets: ['whsec_rotated_active_8812'],
    nowSec: Math.floor(nowMs / 1000) + 10
  });
  assert.strictEqual(verifiedNew.valid, true);
});

core('rejects expired, far-future, and tampered signatures', () => {
  const payload = '{"order":"ord_2041"}';
  const secret = 'whsec_verve_checkout_7731';
  const nowSec = 1700000500;
  const header = signWebhookPayload(payload, [secret], nowSec);

  const stale = verifyWebhookSignature({
    payload,
    header,
    secrets: [secret],
    nowSec: nowSec + 301,
    toleranceSec: 300
  });
  assert.strictEqual(stale.valid, false);
  assert.ok(stale.reason?.includes('expired'));

  const future = verifyWebhookSignature({
    payload,
    header,
    secrets: [secret],
    nowSec: nowSec - 90,
    maxFutureSkewSec: 60
  });
  assert.strictEqual(future.valid, false);
  assert.ok(future.reason?.includes('future skew'));

  const tampered = verifyWebhookSignature({
    payload: '{"order":"ord_9999"}',
    header,
    secrets: [secret],
    nowSec
  });
  assert.strictEqual(tampered.valid, false);
  assert.strictEqual(tampered.reason, 'signature mismatch');
});

core('matches topic wildcard globs and exclusions', () => {
  assert.strictEqual(isValidTopic('invoice.paid'), true);
  assert.strictEqual(isValidTopic('invoice.*'), false);

  assert.strictEqual(matchTopicPattern('invoice.*', 'invoice.paid'), true);
  assert.strictEqual(matchTopicPattern('invoice.*', 'invoice.paid.v2'), false);
  assert.strictEqual(matchTopicPattern('checkout.#', 'checkout'), true);
  assert.strictEqual(matchTopicPattern('checkout.#', 'checkout.session.completed'), true);
  assert.strictEqual(matchTopicPattern('#', 'payout.bank.settled'), true);

  assert.strictEqual(
    matchesAnyTopicPattern(['invoice.*', '!invoice.voided'], 'invoice.paid'),
    true
  );
  assert.strictEqual(
    matchesAnyTopicPattern(['invoice.*', '!invoice.voided'], 'invoice.voided'),
    false
  );
});

core.run();
