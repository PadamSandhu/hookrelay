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
      <div className="hr-diff-box" data-testid="payload-diff-box">
        {diff.payloadLines.map((line, index) => (
          <div key={index} className={clsx('hr-diff-line', `diff-${line.kind}`)}>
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
