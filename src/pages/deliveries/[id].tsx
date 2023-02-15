import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { AttemptWaterfall } from '../../components/AttemptWaterfall';
import { CircuitStatusPill, DeliveryStatusPill } from '../../components/CircuitStatusPill';
import { Layout } from '../../components/Layout';
import { PayloadDiffViewer } from '../../components/PayloadDiffViewer';
import { SignatureDebugger } from '../../components/SignatureDebugger';
import { getTrpcClient } from '../../lib/trpc';
import { DeliveryDetail, DeliveryDiffResult } from '../../shared/types';

export interface DeliveryInspectorPageProps {
  deliveryId?: string;
  initialDetail?: DeliveryDetail | null;
  initialDiff?: DeliveryDiffResult | null;
}

export default function DeliveryInspectorPage({
  deliveryId,
  initialDetail = null,
  initialDiff = null
}: DeliveryInspectorPageProps): React.ReactElement {
  const router = useRouter();
  const resolvedId = deliveryId ?? (router && typeof router.query?.id === 'string' ? router.query.id : '');
  const [detail, setDetail] = useState<DeliveryDetail | null>(initialDetail);
  const [diff, setDiff] = useState<DeliveryDiffResult | null>(initialDiff);
  const [replaying, setReplaying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function loadDelivery(id: string) {
    if (!id) return;
    try {
      const client = getTrpcClient();
      const loaded = await client.query('deliveries.byId', { id });
      setDetail(loaded);
      setDiff(loaded.attempts.length > 0 ? await client.query('deliveries.diff', { deliveryId: id }) : null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load delivery');
    }
  }

  useEffect(() => {
    if (resolvedId && !initialDetail) void loadDelivery(resolvedId);
  }, [resolvedId]);

  async function handleReplay() {
    if (!detail) return;
    setReplaying(true);
    setErrorMsg(null);
    try {
      await getTrpcClient().mutation('deliveries.replay', { id: detail.delivery.id, immediate: true });
      await loadDelivery(detail.delivery.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Replay failed');
    } finally {
      setReplaying(false);
    }
  }

  async function handleSelectCompare(baseId: string, compareId: string) {
    if (!detail) return;
    try {
      const nextDiff = await getTrpcClient().query('deliveries.diff', {
        deliveryId: detail.delivery.id,
        baseAttemptId: baseId,
        compareAttemptId: compareId
      });
      setDiff(nextDiff);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Diff computation failed');
    }
  }

  const latestAttempt = detail && detail.attempts.length > 0 ? detail.attempts[detail.attempts.length - 1] : null;

  return (
    <Layout activeNav="deliveries">
      <div className="hr-header">
        <div>
          <h1 className="hr-title">Delivery {detail?.delivery.id ?? resolvedId ?? ''}</h1>
          <p className="hr-subtitle hr-mono">
            {detail
              ? `${detail.delivery.topic} · event ${detail.event.id}${detail.event.idempotencyKey ? ` · idempotency=${detail.event.idempotencyKey}` : ''}`
              : 'Loading delivery trace...'}
          </p>
        </div>
        <Link href="/"><a className="hr-btn">Back to Overview</a></Link>
      </div>

      {errorMsg ? <div className="hr-alert hr-alert-err">{errorMsg}</div> : null}

      {detail ? (
        <>
          <section className="hr-metrics-grid">
            <div className="hr-metric-card"><div className="hr-metric-label">Delivery Status</div><div style={{ marginTop: 8 }}><DeliveryStatusPill status={detail.delivery.status} /></div></div>
            <div className="hr-metric-card"><div className="hr-metric-label">Target Endpoint</div><div style={{ marginTop: 8 }}><Link href={`/endpoints/${detail.endpoint.id}`}><a>{detail.endpoint.name}</a></Link></div></div>
            <div className="hr-metric-card"><div className="hr-metric-label">Endpoint Circuit</div><div style={{ marginTop: 8 }}><CircuitStatusPill state={detail.endpoint.circuitState} /></div></div>
            <div className="hr-metric-card"><div className="hr-metric-label">Attempts Used</div><div className="hr-metric-value">{detail.delivery.attemptCount}/{detail.delivery.maxAttempts}</div></div>
          </section>

          <AttemptWaterfall
            attempts={detail.attempts}
            onReplay={() => void handleReplay()}
            replaying={replaying}
            onSelectCompare={(baseId, compareId) => void handleSelectCompare(baseId, compareId)}
          />
          <PayloadDiffViewer diff={diff} />
          <SignatureDebugger
            initialHeader={latestAttempt?.requestHeaders['x-hookrelay-signature'] ?? ''}
            initialPayload={latestAttempt?.requestBody ?? JSON.stringify({ id: detail.event.id, topic: detail.event.topic, createdAt: detail.event.createdAt, data: detail.event.payload }, null, 2)}
          />
        </>
      ) : null}
    </Layout>
  );
}
