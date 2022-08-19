import assert from 'assert';
import React from 'react';
import ReactDOMServer from 'react-dom/server';
import { suite } from 'uvu';
import { AttemptWaterfall } from '../src/components/AttemptWaterfall';
import {
  CircuitStatusPill,
  DeliveryStatusPill
} from '../src/components/CircuitStatusPill';
import { Layout } from '../src/components/Layout';
import { PayloadDiffViewer } from '../src/components/PayloadDiffViewer';
import { SignatureDebugger } from '../src/components/SignatureDebugger';
import DeliveryInspectorPage from '../src/pages/deliveries/[id]';
import DlqPage from '../src/pages/dlq';
import EndpointDetailPage from '../src/pages/endpoints/[id]';
import OverviewPage from '../src/pages/index';
import {
  DeliveryAttempt,
  DeliveryDetail,
  DeliveryDiffResult,
  DeliveryJob,
  DlqEntry,
  MetricsOverview,
  PublicEndpoint
} from '../src/shared/types';

const ui = suite('ui');

function renderHtml(element: React.ReactElement): string {
  return ReactDOMServer.renderToString(element);
}

const sampleEndpoint: PublicEndpoint = {
  id: 'ep_northstar_01',
  name: 'Northstar Billing Ledger',
  url: 'https://hooks.northstar-ledger.example/webhooks',
  topicPatterns: ['invoice.*', 'payout.#'],
  rateLimitPerSec: 25,
  timeoutMs: 4000,
  maxAttempts: 4,
  enabled: true,
  circuitState: 'closed',
  consecutiveFailures: 0,
  consecutiveSuccesses: 4,
  circuitOpenedAt: null,
  createdAt: 1700000000000,
  updatedAt: 1700000000000,
  activeSecretPreview: 'whsec_na...9f12',
  rotatedSecretActive: true,
  secretGraceUntil: 1700086400000
};

const sampleDelivery: DeliveryJob = {
  id: 'dlv_inv_001',
  eventId: 'evt_inv_001',
  endpointId: sampleEndpoint.id,
  topic: 'invoice.paid',
  status: 'delivered',
  attemptCount: 2,
  maxAttempts: 4,
  nextAttemptAt: 1700000010000,
  lastStatusCode: 200,
  lastDurationMs: 48,
  lastError: null,
  createdAt: 1700000000000,
  updatedAt: 1700000010000
};

const sampleAttempts: DeliveryAttempt[] = [
  {
    id: 'att_1',
    deliveryId: sampleDelivery.id,
    attemptNumber: 1,
    isReplay: false,
    requestHeaders: {
      'x-hookrelay-signature': 't=1700000000,v1=abc123',
      'x-hookrelay-topic': 'invoice.paid'
    },
    requestBody: '{"invoiceId":"inv_901","amountCents":4800}',
    responseStatus: 503,
    responseHeaders: { 'retry-after': '5' },
    responseSnippet: '{"error":"busy"}',
    errorReason: 'HTTP 503',
    durationMs: 112,
    attemptedAt: 1700000000000
  },
  {
    id: 'att_2',
    deliveryId: sampleDelivery.id,
    attemptNumber: 2,
    isReplay: true,
    requestHeaders: {
      'x-hookrelay-signature': 't=1700000010,v1=def456',
      'x-hookrelay-topic': 'invoice.paid'
    },
    requestBody: '{"invoiceId":"inv_901","amountCents":4800}',
    responseStatus: 200,
    responseHeaders: { 'content-type': 'application/json' },
    responseSnippet: '{"ok":true}',
    errorReason: null,
    durationMs: 48,
    attemptedAt: 1700000010000
  }
];

const sampleDiff: DeliveryDiffResult = {
  deliveryId: sampleDelivery.id,
  baseAttemptId: 'att_1',
  compareAttemptId: 'att_2',
  baseAttemptNumber: 1,
  compareAttemptNumber: 2,
  payloadLines: [
    { kind: 'same', text: '{', leftLine: 1, rightLine: 1 },
    { kind: 'same', text: '  "amountCents": 4800,', leftLine: 2, rightLine: 2 },
    { kind: 'same', text: '  "invoiceId": "inv_901"', leftLine: 3, rightLine: 3 },
    { kind: 'same', text: '}', leftLine: 4, rightLine: 4 }
  ],
  headerChanges: [
    {
      key: 'x-hookrelay-signature',
      kind: 'changed',
      leftValue: 't=1700000000,v1=abc123',
      rightValue: 't=1700000010,v1=def456'
    }
  ],
  hasChanges: true
};

const sampleMetrics: MetricsOverview = {
  totalEvents: 12,
  totalDeliveries: 14,
  deliveredCount: 13,
  pendingCount: 0,
  dlqCount: 1,
  successRate: 92.9,
  p95LatencyMs: 112,
  avgLatencyMs: 54,
  endpointsTotal: 2,
  circuitsOpen: 0,
  circuitsHalfOpen: 0,
  recentThroughputPerMin: 6
};

ui('renders CircuitStatusPill, DeliveryStatusPill, and Layout', () => {
  const pillHtml = renderHtml(
    React.createElement(CircuitStatusPill, { state: 'half_open', consecutiveFailures: 2 })
  );
  assert.ok(pillHtml.includes('half_open'));
  assert.ok(pillHtml.includes('(2 fail)'));

  const dlvPillHtml = renderHtml(
    React.createElement(DeliveryStatusPill, { status: 'dlq' })
  );
  assert.ok(dlvPillHtml.includes('dlq'));

  const layoutHtml = renderHtml(
    React.createElement(Layout, {
      activeNav: 'overview',
      children: React.createElement('div', null, 'body')
    })
  );
  assert.ok(layoutHtml.includes('hookrelay'));
  assert.ok(layoutHtml.includes('Dead-Letter Queue'));
});

ui('renders AttemptWaterfall, PayloadDiffViewer, and SignatureDebugger', () => {
  const waterfallHtml = renderHtml(
    React.createElement(AttemptWaterfall, {
      attempts: sampleAttempts,
      onReplay: () => undefined
    })
  );
  assert.ok(waterfallHtml.includes('Attempt #1'));
  assert.ok(waterfallHtml.includes('REPLAY'));
  assert.ok(waterfallHtml.includes('HTTP 503'));

  const diffHtml = renderHtml(
    React.createElement(PayloadDiffViewer, { diff: sampleDiff })
  );
  assert.ok(diffHtml.includes('x-hookrelay-signature'));
  assert.ok(diffHtml.includes('changes detected'));

  const dbgHtml = renderHtml(
    React.createElement(SignatureDebugger, {
      initialHeader: 't=1700000010,v1=def456',
      initialPayload: '{"invoiceId":"inv_901"}'
    })
  );
  assert.ok(dbgHtml.includes('HMAC Signature Debugger'));
  assert.ok(dbgHtml.includes('t=1700000010'));
});

ui.run();
