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

core('calculates deterministic exponential backoff and parses Retry-After', () => {
  const d1 = calculateBackoffDelayMs(1, { baseMs: 500, jitterRatio: 0 });
  const d2 = calculateBackoffDelayMs(2, { baseMs: 500, jitterRatio: 0 });
  const d3 = calculateBackoffDelayMs(3, { baseMs: 500, maxMs: 1500, jitterRatio: 0 });
  assert.strictEqual(d1, 500);
  assert.strictEqual(d2, 1000);
  assert.strictEqual(d3, 1500);

  const jA = calculateBackoffDelayMs(2, { baseMs: 1000, jitterRatio: 0.2, seed: 42 });
  const jB = calculateBackoffDelayMs(2, { baseMs: 1000, jitterRatio: 0.2, seed: 42 });
  assert.strictEqual(jA, jB);
  assert.ok(jA >= 1600 && jA <= 2400);

  assert.strictEqual(parseRetryAfterMs('12', 1000), 12000);
  assert.strictEqual(parseRetryAfterMs(undefined, 1000), null);
});

core('transitions circuit breaker across closed, open, half_open, and recovered', () => {
  assert.strictEqual(isRetryableHttpOutcome(503), true);
  assert.strictEqual(isRetryableHttpOutcome(404), false);
  assert.strictEqual(isCircuitBreakerFailure(400), false);
  assert.strictEqual(isCircuitBreakerFailure(502), true);

  let state: {
    circuitState: CircuitState;
    consecutiveFailures: number;
    consecutiveSuccesses: number;
    circuitOpenedAt: number | null;
  } = {
    circuitState: 'closed',
    consecutiveFailures: 0,
    consecutiveSuccesses: 0,
    circuitOpenedAt: null
  };

  for (let i = 0; i < 3; i++) {
    state = recordCircuitOutcome(state, false, 1000 + i * 100, {
      failureThreshold: 3
    });
  }
  assert.strictEqual(state.circuitState, 'open');

  const blocked = evaluateCircuitAccess(state, 5000, { cooldownMs: 10000 });
  assert.strictEqual(blocked.allowed, false);

  const probed = evaluateCircuitAccess(state, 12000, { cooldownMs: 10000 });
  assert.strictEqual(probed.allowed, true);
  assert.strictEqual(probed.next.circuitState, 'half_open');

  const afterOne = recordCircuitOutcome(probed.next, true, 12100, {
    successThreshold: 2
  });
  assert.strictEqual(afterOne.circuitState, 'half_open');

  const closedAgain = recordCircuitOutcome(afterOne, true, 12200, {
    successThreshold: 2
  });
  assert.strictEqual(closedAgain.circuitState, 'closed');
  assert.strictEqual(closedAgain.consecutiveFailures, 0);
});

core('computes canonical payload and header diffs between attempts', () => {
  const base: DeliveryAttempt = {
    id: 'att_1',
    deliveryId: 'dlv_1',
    attemptNumber: 1,
    isReplay: false,
    requestHeaders: {
      'x-hookrelay-signature': 't=100,v1=aaa',
      'x-hookrelay-topic': 'invoice.paid'
    },
    requestBody: '{"b":2,"a":1}',
    responseStatus: 500,
    responseHeaders: {},
    responseSnippet: 'err',
    errorReason: 'HTTP 500',
    durationMs: 40,
    attemptedAt: 100000
  };
  const replay: DeliveryAttempt = {
    ...base,
    id: 'att_2',
    attemptNumber: 2,
    isReplay: true,
    requestHeaders: {
      'x-hookrelay-signature': 't=200,v1=bbb',
      'x-hookrelay-topic': 'invoice.paid',
      'x-replay-reason': 'manual'
    },
    requestBody: '{"a":1,"b":3}',
    responseStatus: 200
  };

  const diff = computeAttemptDiff('dlv_1', base, replay);
  assert.strictEqual(diff.hasChanges, true);
  assert.ok(diff.payloadLines.some((l) => l.kind === 'removed' && l.text.includes('"b": 2')));
  assert.ok(diff.payloadLines.some((l) => l.kind === 'added' && l.text.includes('"b": 3')));
  assert.ok(
    diff.headerChanges.some(
      (h) => h.key === 'x-hookrelay-signature' && h.kind === 'changed'
    )
  );
  assert.ok(
    diff.headerChanges.some((h) => h.key === 'x-replay-reason' && h.kind === 'added')
  );
});

core('rejects malformed signature headers and non-hex digests', () => {
  const missingT = verifyWebhookSignature({
    payload: '{}',
    header: 'v1=abcd',
    secrets: ['whsec_abc'],
    nowSec: 1700000000
  });
  assert.strictEqual(missingT.valid, false);
  assert.ok(missingT.reason?.includes('timestamp'));

  const badHex = verifyWebhookSignature({
    payload: '{}',
    header: 't=1700000000,v1=zzzz',
    secrets: ['whsec_abc'],
    nowSec: 1700000000
  });
  assert.strictEqual(badHex.valid, false);
  assert.strictEqual(badHex.reason, 'signature mismatch');
});

core('re-opens half_open circuit immediately on probe failure', () => {
  const halfOpen = {
    circuitState: 'half_open' as CircuitState,
    consecutiveFailures: 0,
    consecutiveSuccesses: 1,
    circuitOpenedAt: 1000
  };
  const reopened = recordCircuitOutcome(halfOpen, false, 9500, {
    failureThreshold: 4
  });
  assert.strictEqual(reopened.circuitState, 'open');
  assert.strictEqual(reopened.circuitOpenedAt, 9500);
});

core('parses HTTP-date Retry-After headers and validates topic patterns', () => {
  const futureDate = new Date(1700000050000).toUTCString();
  const delta = parseRetryAfterMs(futureDate, 1700000000000);
  assert.strictEqual(delta, 50000);

  assert.strictEqual(isValidTopicPattern('invoice.*'), true);
  assert.strictEqual(isValidTopicPattern('invoice..paid'), false);
  assert.strictEqual(isValidTopicPattern(''), false);
});

core.run();
