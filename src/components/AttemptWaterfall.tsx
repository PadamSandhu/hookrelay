import React from 'react';
import clsx from 'clsx';
import { DeliveryAttempt } from '../shared/types';

export interface AttemptWaterfallProps {
  attempts: DeliveryAttempt[];
  onReplay?: () => void;
  replaying?: boolean;
  onSelectCompare?: (baseId: string, compareId: string) => void;
}

export function AttemptWaterfall({
  attempts,
  onReplay,
  replaying = false,
  onSelectCompare
}: AttemptWaterfallProps): React.ReactElement {
  const maxDuration = Math.max(1, ...attempts.map((a) => a.durationMs));
  return (
    <section className="hr-panel">
      <div className="hr-panel-header">
        <h2 className="hr-panel-title">Attempt Waterfall ({attempts.length})</h2>
        {onReplay ? (
          <button type="button" className="hr-btn hr-btn-primary" onClick={onReplay} disabled={replaying}>
            {replaying ? 'Replaying...' : 'Replay Delivery'}
          </button>
        ) : null}
      </div>
      {attempts.length === 0 ? (
        <p className="hr-subtitle">No delivery attempts recorded yet.</p>
      ) : (
        <div className="hr-waterfall">
          {attempts.map((attempt, idx) => {
            const ok = attempt.responseStatus !== null && attempt.responseStatus >= 200 && attempt.responseStatus < 300;
            const widthPct = Math.max(4, Math.round((attempt.durationMs / maxDuration) * 100));
            return (
              <div key={attempt.id} className="hr-attempt-row">
                <div className="hr-attempt-top">
                  <div>
                    <strong className="hr-mono">Attempt #{attempt.attemptNumber}</strong>{' '}
                    {attempt.isReplay ? <span className="hr-pill pill-info">REPLAY</span> : null}{' '}
                    <span className={clsx('hr-pill', ok ? 'pill-delivered' : 'pill-dlq')}>
                      {attempt.responseStatus !== null ? `HTTP ${attempt.responseStatus}` : 'NETWORK_ERR'}
                    </span>
                  </div>
                  <div className="hr-mono">{attempt.durationMs}ms · {new Date(attempt.attemptedAt).toISOString()}</div>
                </div>
                <div className="hr-duration-track"><div className="hr-duration-fill" style={{ width: `${widthPct}%` }} /></div>
                {attempt.errorReason ? <div className="hr-mono" style={{ color: '#991b1b' }}>error: {attempt.errorReason}</div> : null}
                {attempt.responseSnippet ? <div className="hr-mono" style={{ color: '#334155', marginTop: 4 }}>body: {attempt.responseSnippet}</div> : null}
                {onSelectCompare && idx > 0 ? (
                  <div style={{ marginTop: 8 }}>
                    <button type="button" className="hr-btn" onClick={() => onSelectCompare(attempts[0].id, attempt.id)}>
                      Diff #1 vs #{attempt.attemptNumber}
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
