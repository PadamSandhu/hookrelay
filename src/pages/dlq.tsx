import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Layout } from '../components/Layout';
import { getTrpcClient } from '../lib/trpc';
import { DlqEntry } from '../shared/types';

export interface DlqPageProps {
  initialEntries?: DlqEntry[];
}

export default function DlqPage({ initialEntries = [] }: DlqPageProps): React.ReactElement {
  const [entries, setEntries] = useState<DlqEntry[]>(initialEntries);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [topicFilter, setTopicFilter] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [replaying, setReplaying] = useState(false);

  async function loadDlq() {
    try {
      setEntries(await getTrpcClient().query('dlq.list', { limit: 100 }));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load DLQ');
    }
  }

  useEffect(() => {
    if (initialEntries.length === 0) void loadDlq();
  }, []);

  const filtered = entries.filter((entry) =>
    topicFilter.trim()
      ? entry.topic.toLowerCase().includes(topicFilter.trim().toLowerCase()) ||
        entry.endpointName.toLowerCase().includes(topicFilter.trim().toLowerCase())
      : true
  );
  const selectedIds = filtered.filter((entry) => selected[entry.deliveryId]).map((entry) => entry.deliveryId);

  function toggleOne(deliveryId: string) {
    setSelected((prev) => ({ ...prev, [deliveryId]: !prev[deliveryId] }));
  }

  function toggleAll() {
    const allSelected = filtered.length > 0 && filtered.every((entry) => selected[entry.deliveryId]);
    const next: Record<string, boolean> = {};
    if (!allSelected) for (const entry of filtered) next[entry.deliveryId] = true;
    setSelected(next);
  }

  async function replayIds(deliveryIds: string[]) {
    if (deliveryIds.length === 0) return;
    setReplaying(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await getTrpcClient().mutation('dlq.replayBatch', { deliveryIds, immediate: true });
      setStatusMsg(`Replayed ${res.replayedCount} dead-lettered delivery(s).`);
      setSelected({});
      await loadDlq();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Batch replay failed');
    } finally {
      setReplaying(false);
    }
  }

  return (
    <Layout activeNav="dlq">
      <div className="hr-header">
        <div>
          <h1 className="hr-title">Dead-Letter Queue ({filtered.length})</h1>
          <p className="hr-subtitle">Exhausted or non-retryable deliveries queued for inspection and batch replay.</p>
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <button type="button" className="hr-btn" onClick={toggleAll}>Toggle All</button>
          <button
            type="button"
            className="hr-btn hr-btn-primary"
            disabled={replaying || selectedIds.length === 0}
            onClick={() => void replayIds(selectedIds)}
          >
            {replaying ? 'Replaying...' : `Replay Selected (${selectedIds.length})`}
          </button>
        </div>
      </div>

      {statusMsg ? <div className="hr-alert hr-alert-ok">{statusMsg}</div> : null}
      {errorMsg ? <div className="hr-alert hr-alert-err">{errorMsg}</div> : null}

      <section className="hr-panel">
        <div className="hr-panel-header">
          <input
            className="hr-input"
            style={{ maxWidth: 320 }}
            placeholder="Filter by topic or endpoint..."
            value={topicFilter}
            onChange={(e) => setTopicFilter(e.target.value)}
          />
          <button type="button" className="hr-btn" onClick={() => void loadDlq()}>Refresh</button>
        </div>

        <div className="hr-table-wrap">
          <table className="hr-table">
            <thead>
              <tr><th>Select</th><th>Delivery</th><th>Endpoint</th><th>Topic</th><th>Attempts</th><th>Last Error</th><th>Action</th></tr>
            </thead>
            <tbody>
              {filtered.map((entry) => (
                <tr key={entry.id}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Select ${entry.deliveryId}`}
                      checked={Boolean(selected[entry.deliveryId])}
                      onChange={() => toggleOne(entry.deliveryId)}
                    />
                  </td>
                  <td className="hr-mono"><Link href={`/deliveries/${entry.deliveryId}`}><a>{entry.deliveryId}</a></Link></td>
                  <td><Link href={`/endpoints/${entry.endpointId}`}><a>{entry.endpointName}</a></Link></td>
                  <td className="hr-mono">{entry.topic}</td>
                  <td className="hr-mono">{entry.attemptCount}</td>
                  <td className="hr-mono">{entry.lastStatusCode ? `HTTP ${entry.lastStatusCode}` : ''} {entry.lastError ?? ''}</td>
                  <td>
                    <button type="button" className="hr-btn" disabled={replaying} onClick={() => void replayIds([entry.deliveryId])}>
                      Replay
                    </button>
                  </td>
                </tr>
              ))}
              {filtered.length === 0 ? <tr><td colSpan={7} className="hr-subtitle">Dead-letter queue is empty.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </section>
    </Layout>
  );
}
