import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { CircuitStatusPill, DeliveryStatusPill } from '../components/CircuitStatusPill';
import { Layout } from '../components/Layout';
import { getTrpcClient } from '../lib/trpc';
import { DeliveryJob, MetricsOverview, PublicEndpoint } from '../shared/types';

export interface OverviewPageProps {
  initialMetrics?: MetricsOverview;
  initialEndpoints?: PublicEndpoint[];
  initialDeliveries?: DeliveryJob[];
}

const DEFAULT_METRICS: MetricsOverview = {
  totalEvents: 0, totalDeliveries: 0, deliveredCount: 0, pendingCount: 0, dlqCount: 0,
  successRate: 100, p95LatencyMs: 0, avgLatencyMs: 0, endpointsTotal: 0,
  circuitsOpen: 0, circuitsHalfOpen: 0, recentThroughputPerMin: 0
};

export default function OverviewPage({
  initialMetrics = DEFAULT_METRICS,
  initialEndpoints = [],
  initialDeliveries = []
}: OverviewPageProps): React.ReactElement {
  const [metrics, setMetrics] = useState<MetricsOverview>(initialMetrics);
  const [endpoints, setEndpoints] = useState<PublicEndpoint[]>(initialEndpoints);
  const [deliveries, setDeliveries] = useState<DeliveryJob[]>(initialDeliveries);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [epName, setEpName] = useState('');
  const [epUrl, setEpUrl] = useState('');
  const [epPatterns, setEpPatterns] = useState('invoice.*, checkout.#');
  const [pubTopic, setPubTopic] = useState('invoice.paid');
  const [pubIdempKey, setPubIdempKey] = useState('');
  const [pubPayload, setPubPayload] = useState('{\n  "invoiceId": "inv_9042",\n  "amountCents": 14800,\n  "currency": "USD"\n}');

  async function refreshAll() {
    try {
      const client = getTrpcClient();
      const [m, eps, dlvs] = await Promise.all([
        client.query('metrics.overview'),
        client.query('endpoints.list'),
        client.query('deliveries.list', { limit: 25 })
      ]);
      setMetrics(m);
      setEndpoints(eps);
      setDeliveries(dlvs);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load gateway state');
    }
  }

  useEffect(() => {
    if (initialEndpoints.length === 0 && initialDeliveries.length === 0) void refreshAll();
  }, []);

  async function handleCreateEndpoint(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const patterns = epPatterns.split(',').map((p) => p.trim()).filter(Boolean);
      const res = await getTrpcClient().mutation('endpoints.create', { name: epName, url: epUrl, topicPatterns: patterns });
      setEpName('');
      setEpUrl('');
      setStatusMsg(`Registered ${res.endpoint.name} (secret: ${res.secret})`);
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Endpoint creation failed');
    }
  }

  async function handlePublishEvent(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const parsedPayload = JSON.parse(pubPayload) as Record<string, unknown>;
      const res = await getTrpcClient().mutation('events.publish', {
        topic: pubTopic.trim(),
        payload: parsedPayload,
        idempotencyKey: pubIdempKey.trim() || undefined,
        dispatchNow: true
      });
      setStatusMsg(`Event ${res.event.id} ${res.deduplicated ? 'deduplicated' : `fanned out to ${res.deliveries.length} endpoint(s)`}`);
      await refreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Event publish failed');
    }
  }

  return (
    <Layout activeNav="overview">
      <div className="hr-header">
        <div>
          <h1 className="hr-title">Webhook Gateway Overview</h1>
          <p className="hr-subtitle">Delivery throughput, circuit health, endpoint routing, and recent dispatch log.</p>
        </div>
        <button type="button" className="hr-btn" onClick={() => void refreshAll()}>Refresh</button>
      </div>

      <section className="hr-metrics-grid" aria-label="Gateway Metrics">
        {[
          ['Success Rate', `${metrics.successRate}%`],
          ['p95 Latency', `${metrics.p95LatencyMs} ms`],
          ['Throughput (1m)', `${metrics.recentThroughputPerMin} req`],
          ['Deliveries', String(metrics.totalDeliveries)],
          ['Circuits Open', String(metrics.circuitsOpen)],
          ['DLQ Depth', String(metrics.dlqCount)]
        ].map(([label, val]) => (
          <div key={label} className="hr-metric-card">
            <div className="hr-metric-label">{label}</div>
            <div className="hr-metric-value">{val}</div>
          </div>
        ))}
      </section>

      {statusMsg ? <div className="hr-alert hr-alert-ok">{statusMsg}</div> : null}
      {errorMsg ? <div className="hr-alert hr-alert-err">{errorMsg}</div> : null}

      <section className="hr-panel">
        <div className="hr-panel-header"><h2 className="hr-panel-title">Subscriber Endpoints ({endpoints.length})</h2></div>
        <div className="hr-table-wrap">
          <table className="hr-table">
            <thead><tr><th>Name</th><th>Target URL</th><th>Topics</th><th>Circuit</th></tr></thead>
            <tbody>
              {endpoints.map((ep) => (
                <tr key={ep.id}>
                  <td><Link href={`/endpoints/${ep.id}`}><a><strong>{ep.name}</strong></a></Link></td>
                  <td className="hr-mono">{ep.url}</td>
                  <td className="hr-mono">{ep.topicPatterns.join(', ')}</td>
                  <td><CircuitStatusPill state={ep.circuitState} consecutiveFailures={ep.consecutiveFailures} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </Layout>
  );
}
