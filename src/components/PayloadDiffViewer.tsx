import React from 'react';
import clsx from 'clsx';
import { DeliveryDiffResult } from '../shared/types';

export interface PayloadDiffViewerProps {
  diff: DeliveryDiffResult | null;
}

export function PayloadDiffViewer({ diff }: PayloadDiffViewerProps): React.ReactElement {
  if (!diff) {
    return (
      <section className="hr-panel">
        <div className="hr-panel-header"><h2 className="hr-panel-title">Payload &amp; Header Diff</h2></div>
        <p className="hr-subtitle">At least one recorded attempt is required to compute a diff.</p>
      </section>
    );
  }
  return (
    <section className="hr-panel">
      <div className="hr-panel-header">
        <h2 className="hr-panel-title">Payload &amp; Header Diff (Attempt #{diff.baseAttemptNumber} vs #{diff.compareAttemptNumber})</h2>
        <span className={clsx('hr-pill', diff.hasChanges ? 'pill-retrying' : 'pill-delivered')}>
          {diff.hasChanges ? 'changes detected' : 'identical'}
        </span>
      </div>
      <h3 className="hr-label" style={{ marginBottom: 8 }}>Request Headers</h3>
      <div className="hr-table-wrap" style={{ marginBottom: 16 }}>
        <table className="hr-table">
          <thead>
            <tr><th>Header</th><th>Status</th><th>Attempt #{diff.baseAttemptNumber}</th><th>Attempt #{diff.compareAttemptNumber}</th></tr>
          </thead>
          <tbody>
            {diff.headerChanges.map((item) => (
              <tr key={item.key}>
                <td className="hr-mono">{item.key}</td>
                <td>
                  <span className={clsx('hr-pill', item.kind === 'same' ? 'pill-delivered' : item.kind === 'changed' ? 'pill-retrying' : item.kind === 'added' ? 'pill-delivered' : 'pill-dlq')}>
                    {item.kind}
                  </span>
                </td>
                <td className="hr-mono">{item.leftValue ?? '—'}</td>
                <td className="hr-mono">{item.rightValue ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3 className="hr-label" style={{ marginBottom: 8 }}>Canonical JSON Body</h3>
      <div className="hr-diff-box" data-testid="payload-diff-box">
        {diff.payloadLines.map((line, index) => (
          <div key={`${index}-${line.leftLine ?? 'n'}-${line.rightLine ?? 'n'}`} className={clsx('hr-diff-line', `diff-${line.kind}`)}>
            <span>{line.leftLine ?? ''}</span>
            <span>{line.rightLine ?? ''}</span>
            <span>{line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '}</span>
            <span>{line.text}</span>
          </div>
        ))}
      </div>
    </section>
  );
}
