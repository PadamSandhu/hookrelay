import React, { useState } from 'react';
import { SignatureVerifyResult } from '../shared/types';

export interface SignatureDebuggerProps {
  initialHeader?: string;
  initialPayload?: string;
  initialSecrets?: string;
}

function parseHeaderPreview(header: string): { timestampSec: number | null; v1Count: number } {
  let timestampSec: number | null = null;
  let v1Count = 0;
  for (const part of header.split(',')) {
    const trimmed = part.trim();
    const idx = trimmed.indexOf('=');
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    const val = trimmed.slice(idx + 1).trim();
    if (key === 't' && /^\d+$/.test(val)) timestampSec = Number.parseInt(val, 10);
    else if (key === 'v1' && val.length > 0) v1Count += 1;
  }
  return { timestampSec, v1Count };
}

export function SignatureDebugger({
  initialHeader = '',
  initialPayload = '',
  initialSecrets = ''
}: SignatureDebuggerProps): React.ReactElement {
  const [header, setHeader] = useState(initialHeader);
  const [payload, setPayload] = useState(initialPayload);
  const [secretsText, setSecretsText] = useState(initialSecrets);
  const [toleranceSec, setToleranceSec] = useState('300');
  const [result, setResult] = useState<SignatureVerifyResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const preview = parseHeaderPreview(header);

  async function handleVerify(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setVerifying(true);
    try {
      const secrets = secretsText.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
      const res = await fetch('/v1/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ payload, header, secrets, toleranceSec: Number.parseInt(toleranceSec, 10) || 300 })
      });
      const data = await res.json();
      if (!res.ok) setError(data.error || 'Verification request failed');
      else setResult(data as SignatureVerifyResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error');
    } finally {
      setVerifying(false);
    }
  }

  return (
    <section className="hr-panel">
      <div className="hr-panel-header">
        <h2 className="hr-panel-title">HMAC Signature Debugger</h2>
        <span className="hr-mono">t={preview.timestampSec ?? 'missing'} · {preview.v1Count} v1 tag(s)</span>
      </div>
      <form onSubmit={handleVerify}>
        <div className="hr-form-row">
          <label className="hr-label" htmlFor="sig-header-input">x-hookrelay-signature Header</label>
          <input id="sig-header-input" className="hr-input hr-mono" value={header} onChange={(e) => setHeader(e.target.value)} placeholder="t=1700000000,v1=..." />
        </div>
        <div className="hr-grid-2" style={{ marginBottom: 0 }}>
          <div className="hr-form-row">
            <label className="hr-label" htmlFor="sig-secrets-input">Candidate Secrets (comma or newline separated)</label>
            <textarea id="sig-secrets-input" className="hr-textarea" value={secretsText} onChange={(e) => setSecretsText(e.target.value)} placeholder="whsec_primary, whsec_rotated" />
          </div>
          <div className="hr-form-row">
            <label className="hr-label" htmlFor="sig-payload-input">Raw JSON Request Body</label>
            <textarea id="sig-payload-input" className="hr-textarea" value={payload} onChange={(e) => setPayload(e.target.value)} placeholder='{"id":"evt_123","topic":"invoice.paid","data":{}}' />
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ width: 160 }}>
            <label className="hr-label" htmlFor="sig-tolerance-input">Replay Window (sec)</label>
            <input id="sig-tolerance-input" className="hr-input hr-mono" value={toleranceSec} onChange={(e) => setToleranceSec(e.target.value)} />
          </div>
          <button type="submit" className="hr-btn hr-btn-primary" disabled={verifying}>{verifying ? 'Verifying...' : 'Verify Signature'}</button>
        </div>
      </form>
      {error ? <div className="hr-alert hr-alert-err">{error}</div> : null}
      {result ? (
        <div className={`hr-alert ${result.valid ? 'hr-alert-ok' : 'hr-alert-err'}`} data-testid="signature-verify-result">
          <strong>{result.valid ? 'VALID SIGNATURE' : 'VERIFICATION FAILED'}</strong>
          <div className="hr-mono" style={{ marginTop: 4 }}>
            matchedSecretIndex={String(result.matchedSecretIndex)} · ageSec={String(result.ageSec)} · checked={result.signaturesChecked}
            {result.reason ? ` · reason=${result.reason}` : ''}
          </div>
        </div>
      ) : null}
    </section>
  );
}
