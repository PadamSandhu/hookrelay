import React from 'react';
import clsx from 'clsx';
import { CircuitState, DeliveryStatus } from '../shared/types';

export interface CircuitStatusPillProps {
  state: CircuitState;
  consecutiveFailures?: number;
}

export function CircuitStatusPill({
  state,
  consecutiveFailures
}: CircuitStatusPillProps): React.ReactElement {
  const label =
    state === 'closed'
      ? 'closed'
      : state === 'half_open'
      ? 'half_open'
      : 'open';

  return (
    <span
      className={clsx('hr-pill', `pill-${state}`)}
      data-testid="circuit-status-pill"
    >
      <span>{label}</span>
      {consecutiveFailures !== undefined && consecutiveFailures > 0 ? (
        <span>({consecutiveFailures} fail)</span>
      ) : null}
    </span>
  );
}

export interface DeliveryStatusPillProps {
  status: DeliveryStatus;
}

export function DeliveryStatusPill({
  status
}: DeliveryStatusPillProps): React.ReactElement {
  return (
    <span
      className={clsx('hr-pill', `pill-${status}`)}
      data-testid="delivery-status-pill"
    >
      {status}
    </span>
  );
}
