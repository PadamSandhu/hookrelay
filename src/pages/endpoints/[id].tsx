import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { CircuitStatusPill, DeliveryStatusPill } from '../../components/CircuitStatusPill';
import { Layout } from '../../components/Layout';
import { getTrpcClient } from '../../lib/trpc';
import { DeliveryJob, PublicEndpoint } from '../../shared/types';

export interface EndpointDetailPageProps {
  endpointId?: string;
  initialEndpoint?: PublicEndpoint | null;
  initialDeliveries?: DeliveryJob[];
}

export default function EndpointDetailPage({
  endpointId,
  initialEndpoint = null,
  initialDeliveries = []
}: EndpointDetailPageProps): React.ReactElement {
  const router = useRouter();
  const resolvedId = endpointId ?? (router && typeof router.query?.id === 'string' ? router.query.id : '');
  const [endpoint, setEndpoint] = useState<PublicEndpoint | null>(initialEndpoint);
  const [deliveries, setDeliveries] = useState<DeliveryJob[]>(initialDeliveries);
  const [graceSec, setGraceSec] = useState('86400');
  const [rotatedSecret, setRotatedSecret] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);

  async function loadEndpoint(id: string) {
    if (!id) return;
    try {
      const res = await getTrpcClient().query('endpoints.byId', { id });
      setEndpoint(res.endpoint);
      setDeliveries(res.deliveries);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load endpoint');
    }
  }

  useEffect(() => {
    if (resolvedId && !initialEndpoint) void loadEndpoint(resolvedId);
  }, [resolvedId]);

  async function handleRotateSecret(e: React.FormEvent) {
    e.preventDefault();
    if (!endpoint) return;
    setRotating(true);
    setErrorMsg(null);
    try {
      const res = await getTrpcClient().mutation('endpoints.rotateSecret', {
        id: endpoint.id,
        gracePeriodSec: Number.parseInt(graceSec, 10) || 86400
      });
      setEndpoint(res.endpoint);
      setRotatedSecret(res.newSecret);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Secret rotation failed');
    } finally {
      setRotating(false);
    }
  }

  return (
    <Layout activeNav="endpoints">
      <div className="hr-header">
        <div>
          <h1 className="hr-title">{endpoint ? endpoint.name : `Endpoint ${resolvedId || ''}`}</h1>
          <p className="hr-subtitle hr-mono">{endpoint?.url ?? 'Loading endpoint...'}</p>
        </div>
        <Link href="/"><a className="hr-btn">Back to Overview</a></Link>
      </div>

      {errorMsg ? <div className="hr-alert hr-alert-err">{errorMsg}</div> : null}

      {endpoint ? (
        <>
          <section className="hr-metrics-grid">
            <div className="hr-metric-card">
              <div className="hr-metric-label">Circuit State</div>
              <div style={{ marginTop: 8 }}>
                <CircuitStatusPill state={endpoint.circuitState} consecutiveFailures={endpoint.consecutiveFailures} />
              </div>
            </div>
            <div className="hr-metric-card"><div className="hr-metric-label">Rate Limit</div><div className="hr-metric-value">{endpoint.rateLimitPerSec}/s</div></div>
            <div className="hr-metric-card"><div className="hr-metric-label">Timeout</div><div className="hr-metric-value">{endpoint.timeoutMs} ms</div></div>
            <div className="hr-metric-card"><div className="hr-metric-label">Max Attempts</div><div className="hr-metric-value">{endpoint.maxAttempts}</div></div>
          </section>

          <section className="hr-panel">
            <div className="hr-panel-header">
              <h2 className="hr-panel-title">Signing Secret &amp; Rotation</h2>
              <span className="hr-mono">active={endpoint.activeSecretPreview}{endpoint.rotatedSecretActive ? ' · dual-key grace active' : ''}</span>
            </div>
            <p className="hr-subtitle" style={{ marginBottom: 12 }}>
              Topic subscriptions: <span className="hr-mono">{endpoint.topicPatterns.join(', ')}</span>
            </p>
            <form onSubmit={handleRotateSecret} style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <div style={{ width: 200 }}>
                <label className="hr-label" htmlFor="grace-sec-input">Grace Period (seconds)</label>
                <input id="grace-sec-input" className="hr-input hr-mono" value={graceSec} onChange={(e) => setGraceSec(e.target.value)} />
              </div>
              <button type="submit" className="hr-btn hr-btn-primary" disabled={rotating}>{rotating ? 'Rotating...' : 'Rotate Secret'}</button>
            </form>
            {rotatedSecret ? <div className="hr-alert hr-alert-ok hr-mono">New signing secret (copy now): {rotatedSecret}</div> : null}
          </section>

          <section className="hr-panel">
            <div className="hr-panel-header"><h2 className="hr-panel-title">Endpoint Deliveries ({deliveries.length})</h2></div>
            <div className="hr-table-wrap">
              <table className="hr-table">
                <thead><tr><th>Delivery ID</th><th>Topic</th><th>Status</th><th>Attempts</th><th>HTTP</th><th>Error</th></tr></thead>
                <tbody>
                  {deliveries.map((dlv) => (
                    <tr key={dlv.id}>
                      <td className="hr-mono"><Link href={`/deliveries/${dlv.id}`}><a>{dlv.id}</a></Link></td>
                      <td className="hr-mono">{dlv.topic}</td>
                      <td><DeliveryStatusPill status={dlv.status} /></td>
                      <td className="hr-mono">{dlv.attemptCount}/{dlv.maxAttempts}</td>
                      <td className="hr-mono">{dlv.lastStatusCode !== null ? dlv.lastStatusCode : '—'}</td>
                      <td className="hr-mono">{dlv.lastError ?? '—'}</td>
                    </tr>
                  ))}
                  {deliveries.length === 0 ? <tr><td colSpan={6} className="hr-subtitle">No deliveries dispatched to this endpoint yet.</td></tr> : null}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : null}
    </Layout>
  );
}
