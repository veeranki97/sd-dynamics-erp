// Client-side helper to optionally apply real cryptographic .pfx signing via local server.
// Fail-closed: NEVER downloads an unsigned PDF that visually claims "DIGITALLY SIGNED".
import { toast } from '../components/Toast';
import { executeSaveWithOptionalPfx, normalizePfxTargetKey } from './pfxSignCore';

export { executeSaveWithOptionalPfx, normalizePfxTargetKey };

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
 * Fails closed: never downloads an unsigned PDF claiming to be digitally signed.
 */
export async function saveJsPdfWithOptionalPfx(doc, filename, docType, opts = {}) {
  return executeSaveWithOptionalPfx({
    doc,
    filename,
    docType,
    opts,
    getStatusImpl: getPfxStatusCached,
    fetchImpl: fetch,
    buildAuthHeadersImpl: authHeaders,
    downloadSignedImpl: downloadBase64Pdf,
    notifyImpl: toast,
  });
}
