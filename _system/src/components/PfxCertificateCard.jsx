// Settings → Security card: upload .pfx / .p12 certificate (DPAPI-encrypted at rest)
// and choose exactly which PDF document types get cryptographically signed.
import { useState, useEffect, useRef } from 'react';
import { ShieldCheck, Upload, Trash2, CheckCircle2, AlertTriangle } from 'lucide-react';
import { toast } from './Toast';
import { confirmAction } from './ConfirmModal';
import { PFX_DOC_TARGET_LABELS, invalidatePfxStatusCache } from '../utils/pfxSign';

function authHeaders(extra = {}) {
  const h = { 'Content-Type': 'application/json', ...extra };
  try {
    const tok = sessionStorage.getItem('sd_session_token') || '';
    if (tok) {
      h['Authorization'] = `Bearer ${tok}`;
      h['X-SD-Session'] = tok;
    }
  } catch { /* ignore */ }
  return h;
}

function PillSwitch({ checked, onChange, label }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      style={{
        position: 'relative', width: 34, height: 19, borderRadius: 999, border: 'none', padding: 0,
        cursor: 'pointer', flexShrink: 0,
        background: checked ? 'var(--primary, #2563eb)' : 'var(--border, #cbd5e1)',
        transition: 'background 0.16s ease',
      }}
    >
      <span style={{
        position: 'absolute', top: 2, left: checked ? 17 : 2, width: 15, height: 15,
        borderRadius: '50%', background: '#fff', boxShadow: '0 1px 2px rgba(15,23,42,.28)',
        transition: 'left 0.16s ease',
      }} />
    </button>
  );
}

export default function PfxCertificateCard() {
  const [status, setStatus] = useState(null);
  const [password, setPassword] = useState('');
  const [savePassword, setSavePassword] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [selectedFile, setSelectedFile] = useState(null);
  const fileRef = useRef(null);

  const loadStatus = async () => {
    try {
      const r = await fetch('/api/pdf/pfx-status', { credentials: 'same-origin', headers: authHeaders() });
      if (r.ok) {
        const j = await r.json();
        setStatus(j);
      }
    } catch { /* ignore */ }
  };

  useEffect(() => { loadStatus(); }, []);

  const handleUpload = async () => {
    if (!selectedFile) { toast('Choose a .pfx or .p12 file first', 'warning'); return; }
    setUploading(true);
    try {
      const buf = await selectedFile.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      const pfxBase64 = btoa(bin);
      const r = await fetch('/api/pdf/pfx-upload', {
        method: 'POST',
        credentials: 'same-origin',
        headers: authHeaders(),
        body: JSON.stringify({ pfxBase64, filename: selectedFile.name, password, savePassword }),
      });
      const rawText = await r.text();
      let j = {};
      try { j = rawText ? JSON.parse(rawText) : {}; } catch { j = {}; }
      if (!r.ok || !j.ok) {
        const hint = j.error
          || (r.status === 404
            ? 'HTTP 404 — stale server is running. Stop & restart SD Dynamics completely.'
            : `HTTP ${r.status} — ${rawText.slice(0, 120) || 'Could not validate .pfx certificate'}`);
        throw new Error(hint);
      }
      invalidatePfxStatusCache();
      setStatus(j);
      setPassword('');
      setSelectedFile(null);
      if (fileRef.current) fileRef.current.value = '';
      toast(`Certificate verified & saved: ${j.subjectCN}`, 'success', 4000);
    } catch (e) {
      toast(e?.message || 'Certificate upload failed', 'error', 6000);
    } finally {
      setUploading(false);
    }
  };

  const saveTargets = async (nextEnabled, nextTargets) => {
    try {
      const r = await fetch('/api/pdf/pfx-targets', {
        method: 'POST',
        credentials: 'same-origin',
        headers: authHeaders(),
        body: JSON.stringify({ enabled: nextEnabled, targets: nextTargets }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.error || 'Save failed');
      invalidatePfxStatusCache();
      setStatus(j);
      toast('PDF signing preferences saved', 'success', 2000);
    } catch (e) {
      toast(e?.message || 'Could not save preferences', 'error');
    }
  };

  const handleRemove = async () => {
    const ok = await confirmAction({
      title: 'Remove .pfx certificate?',
      message: 'Removes the encrypted certificate and password from this PC. Exported PDFs will continue normally without cryptographic signing.',
      confirmLabel: 'Remove',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      const r = await fetch('/api/pdf/pfx', { method: 'DELETE', credentials: 'same-origin', headers: authHeaders() });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.error || 'Failed');
      invalidatePfxStatusCache();
      setStatus(j);
      toast('Certificate removed', 'success');
    } catch (e) {
      toast(e?.message || 'Remove failed', 'error');
    }
  };

  const expColor = status?.isExpired ? '#dc2626' : (status?.daysUntilExpiry != null && status.daysUntilExpiry <= 30 ? '#d97706' : '#059669');
  const expText = status?.isExpired
    ? 'Expired'
    : (status?.validTo ? `Valid until ${new Date(status.validTo).toLocaleDateString('en-IN')}` : '');

  return (
    <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 700, fontSize: '0.88rem' }}>
          <ShieldCheck size={16} color="var(--primary)" /> Digital Certificate (.pfx / .p12 PDF Signing)
        </div>
        {status?.configured && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{status.enabled ? 'Signing ON' : 'Signing OFF'}</span>
            <PillSwitch
              checked={!!status.enabled}
              label="Enable .pfx PDF signing"
              onChange={(v) => saveTargets(v, status.targets || {})}
            />
          </div>
        )}
      </div>
      <p style={{ margin: '0 0 10px', fontSize: '0.73rem', color: 'var(--text-muted)', lineHeight: 1.45 }}>
        Embeds a real <strong>PKCS#7 cryptographic signature</strong> into downloaded PDFs (tamper-evident in Adobe Reader / Foxit).
        Your certificate and password are stored <strong>Windows DPAPI-encrypted</strong> locally and are <strong>never</strong> included in backups, Google Drive uploads, or Git.
      </p>

      {status?.configured ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{
            padding: '10px 12px', borderRadius: 10, background: 'var(--bg-secondary)',
            border: `1px solid ${status.isExpired ? '#fecaca' : 'var(--border)'}`,
            display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap',
          }}>
            <div style={{ fontSize: '0.75rem', lineHeight: 1.5 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
                {status.isExpired ? <AlertTriangle size={14} color="#dc2626" /> : <CheckCircle2 size={14} color="#059669" />}
                {status.subjectCN}
              </div>
              <div style={{ color: 'var(--text-muted)' }}>
                Issuer: {status.issuerCN} {expText && <>· <strong style={{ color: expColor }}>{expText}</strong></>}
              </div>
              {(status.subjectO || status.subjectOU || status.certLocation) && (
                <div style={{ color: 'var(--text-muted)' }}>
                  {[status.subjectO, status.subjectOU].filter(Boolean).join(' · ')}
                  {(status.subjectO || status.subjectOU) && status.certLocation ? ' · ' : ''}
                  {status.certLocation ? `Location: ${status.certLocation}` : ''}
                </div>
              )}
              {(status.subjectEmail || status.subjectSerial) && (
                <div style={{ fontSize: '0.67rem', color: 'var(--text-muted)' }}>
                  {status.subjectEmail ? `Email: ${status.subjectEmail}` : ''}
                  {status.subjectEmail && status.subjectSerial ? ' · ' : ''}
                  {status.subjectSerial ? `ID: ${status.subjectSerial}` : ''}
                </div>
              )}
              {status.serialNumber && (
                <div style={{ fontSize: '0.67rem', fontFamily: 'monospace', color: 'var(--text-muted)' }}>Serial: {status.serialNumber}</div>
              )}
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setStatus(prev => ({ ...prev, configured: false, _replacing: true }))}>
                Replace .pfx
              </button>
              <button type="button" className="btn btn-secondary btn-sm" style={{ color: '#dc2626' }} onClick={handleRemove}>
                <Trash2 size={13} /> Remove
              </button>
            </div>
          </div>

          <div style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--bg-card, #fff)' }}>
            <div style={{ fontSize: '0.74rem', fontWeight: 700, marginBottom: 8 }}>Where to apply .pfx signature</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '8px 14px' }}>
              {PFX_DOC_TARGET_LABELS.map(item => {
                const isOn = !!status?.targets?.[item.key];
                return (
                  <div key={item.key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: '0.75rem' }}>
                    <span style={{ color: isOn ? 'var(--text)' : 'var(--text-muted)' }}>{item.label}</span>
                    <PillSwitch
                      checked={isOn}
                      label={`Sign ${item.label}`}
                      onChange={(v) => saveTargets(!!status.enabled, { ...(status.targets || {}), [item.key]: v })}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ) : (
        <div style={{
          padding: '12px', borderRadius: 10, background: 'var(--bg-secondary)', border: '1px dashed var(--border)',
          display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10, alignItems: 'end',
        }}>
          <div>
            <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 600, marginBottom: 4 }}>Certificate file (.pfx / .p12)</label>
            <input
              ref={fileRef}
              type="file"
              accept=".pfx,.p12,application/x-pkcs12"
              className="form-input"
              style={{ fontSize: '0.74rem', padding: '5px 8px' }}
              onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 600, marginBottom: 4 }}>Certificate password</label>
            <input
              type="password"
              className="form-input"
              placeholder="Enter .pfx password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              style={{ fontSize: '0.78rem' }}
            />
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-primary btn-sm" disabled={uploading || !selectedFile} onClick={handleUpload}>
              <Upload size={14} /> {uploading ? 'Verifying…' : 'Verify & Save .pfx'}
            </button>
            {status?._replacing && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={loadStatus}>Cancel</button>
            )}
          </div>
          <label style={{ gridColumn: '1 / -1', display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.71rem', color: 'var(--text-muted)', cursor: 'pointer' }}>
            <input type="checkbox" checked={savePassword} onChange={(e) => setSavePassword(e.target.checked)} style={{ accentColor: 'var(--primary)' }} />
            Encrypt &amp; remember password locally on this Windows user (DPAPI) for 1-click PDF signing
          </label>
        </div>
      )}
    </div>
  );
}
