import { DeliveryAttempt, DeliveryDiffResult, DiffLine, HeaderDiffItem } from '../shared/types';

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) sorted[key] = sortKeysDeep(record[key]);
    return sorted;
  }
  return value;
}

export function formatCanonicalLines(rawBody: string): string[] {
  const trimmed = rawBody.trim();
  if (!trimmed) return [''];
  try {
    return JSON.stringify(sortKeysDeep(JSON.parse(trimmed)), null, 2).split('\n');
  } catch {
    return rawBody.split('\n');
  }
}

export function diffLineArrays(left: string[], right: string[]): DiffLine[] {
  const m = left.length;
  const n = right.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = left[i] === right[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (left[i] === right[j]) {
      lines.push({ kind: 'same', text: left[i], leftLine: i + 1, rightLine: j + 1 });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ kind: 'removed', text: left[i], leftLine: i + 1, rightLine: null });
      i += 1;
    } else {
      lines.push({ kind: 'added', text: right[j], leftLine: null, rightLine: j + 1 });
      j += 1;
    }
  }
  while (i < m) { lines.push({ kind: 'removed', text: left[i], leftLine: i + 1, rightLine: null }); i += 1; }
  while (j < n) { lines.push({ kind: 'added', text: right[j], leftLine: null, rightLine: j + 1 }); j += 1; }
  return lines;
}

export function diffHeaders(
  leftHeaders: Record<string, string>,
  rightHeaders: Record<string, string>
): HeaderDiffItem[] {
  const leftMap = new Map<string, string>();
  const rightMap = new Map<string, string>();
  for (const [k, v] of Object.entries(leftHeaders)) leftMap.set(k.toLowerCase(), v);
  for (const [k, v] of Object.entries(rightHeaders)) rightMap.set(k.toLowerCase(), v);

  return Array.from(new Set([...leftMap.keys(), ...rightMap.keys()]))
    .sort()
    .map((key) => {
      const leftValue = leftMap.has(key) ? leftMap.get(key)! : null;
      const rightValue = rightMap.has(key) ? rightMap.get(key)! : null;
      const kind =
        leftValue === null ? 'added' : rightValue === null ? 'removed' : leftValue !== rightValue ? 'changed' : 'same';
      return { key, kind, leftValue, rightValue };
    });
}

export function computeAttemptDiff(
  deliveryId: string,
  baseAttempt: DeliveryAttempt,
  compareAttempt: DeliveryAttempt
): DeliveryDiffResult {
  const payloadLines = diffLineArrays(
    formatCanonicalLines(baseAttempt.requestBody),
    formatCanonicalLines(compareAttempt.requestBody)
  );
  const headerChanges = diffHeaders(baseAttempt.requestHeaders, compareAttempt.requestHeaders);
  return {
    deliveryId,
    baseAttemptId: baseAttempt.id,
    compareAttemptId: compareAttempt.id,
    baseAttemptNumber: baseAttempt.attemptNumber,
    compareAttemptNumber: compareAttempt.attemptNumber,
    payloadLines,
    headerChanges,
    hasChanges:
      payloadLines.some((l) => l.kind !== 'same') ||
      headerChanges.some((h) => h.kind !== 'same')
  };
}
