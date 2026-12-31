// Client-side helper to optionally apply real cryptographic .pfx signing via local server.
// Falls back cleanly to standard unsigned download if disabled, unconfigured, or on error.
import { toast } from '../components/Toast';

let _statusCache = null;
let _statusTs = 0;

export const PFX_DOC_TARGET_LABELS = [
  { key: 'invoice',       label: 'Tax Invoices' },
  { key: 'quotation',     label: 'Quotations' },
  { key: 'proforma',      label: 'Proforma Invoices' },
  { key: 'delivery',      label: 'Delivery Challans' },
  { key: 'creditNote',    label: 'Credit / Debit Notes' },
  { key: 'purchaseOrder', label: 'Purchase Orders' },
  { key: 'receipt',       label: 'Payment Receipts' },
  { key: 'letter',        label: 'Official Letters' },
  { key: 'bdv',           label: 'BDV Reports' },
];

export function invalidatePfxStatusCache() {
  _statusCache = null;
  _statusTs = 0;
}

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

export async function getPfxStatusCached() {
  if (_statusCache && (Date.now() - _statusTs) < 8000) return _statusCache;
  try {
    const r = await fetch('/api/pdf/pfx-status', { credentials: 'same-origin', headers: authHeaders() });
    if (!r.ok) return null;
    const j = await r.json();
    _statusCache = j;
    _statusTs = Date.now();
    return j;
  } catch {
    return null;
  }
}

export async function getActivePfxInfoFor(docType) {
  const status = await getPfxStatusCached();
  const key = normalizePfxTargetKey(docType);
  return (status?.configured && status?.enabled && status?.targets?.[key]) ? status : null;
}

export function normalizePfxTargetKey(rawType) {
  const s = String(rawType || '').toLowerCase();
  if (/quotation|quote|estimate/.test(s)) return 'quotation';
  if (/proforma|pi\b/.test(s)) return 'proforma';
  if (/delivery|challan|dc\b/.test(s)) return 'delivery';
  if (/credit|debit|cn\b|dn\b/.test(s)) return 'creditNote';
  if (/purchase|po\b/.test(s)) return 'purchaseOrder';
  if (/receipt|rec\b/.test(s)) return 'receipt';
  if (/bdv/.test(s)) return 'bdv';
  if (/letter/.test(s)) return 'letter';
  return 'invoice';
}

function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function downloadBase64Pdf(b64, filename) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return blob;
}

/**
 * Saves a jsPDF document — automatically embeds a real PKCS#7 .pfx signature
 * when configured & enabled for `docType` in Settings → Security.
 */
export async function saveJsPdfWithOptionalPfx(doc, filename, docType, opts = {}) {
  const targetKey = normalizePfxTargetKey(docType);
  try {
    const status = await getPfxStatusCached();
    if (!status?.configured || !status?.enabled || !status?.targets?.[targetKey]) {
      doc.save(filename);
      return { signed: false, signedBlob: null };
    }
    const ab = doc.output('arraybuffer');
    const pdfBase64 = arrayBufferToBase64(ab);
    const r = await fetch('/api/pdf/sign-pfx', {
      method: 'POST',
      credentials: 'same-origin',
      headers: authHeaders(),
      body: JSON.stringify({
        pdfBase64,
        docType: targetKey,
        reason: opts.reason || `Digitally signed ${targetKey}`,
        location: (status.subjectL || status.subjectST) ? status.certLocation : (opts.location || status.certLocation || 'India'),
        contactInfo: opts.contactInfo || status.subjectEmail || '',
        sigRect: doc?.__sdPfxSigRect || null,
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j?.ok && j?.signedBase64 && !j?.skipped) {
      const signedBlob = downloadBase64Pdf(j.signedBase64, filename);
      toast(`PDF digitally signed (.pfx): ${j.signer || 'DSC'}`, 'success', 3200);
      return { signed: true, signer: j.signer, signedBlob };
    }
    if (!j?.skipped && j?.error) {
      toast(`.pfx signing skipped (${j.error}) — downloaded unsigned PDF`, 'warning', 5000);
    }
  } catch (e) {
    toast(`.pfx signing failed (${e?.message || 'error'}) — downloaded unsigned PDF`, 'warning', 4500);
  }
  doc.save(filename);
  return { signed: false, signedBlob: null };
}
