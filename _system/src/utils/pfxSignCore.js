// Pure, Node-safe core logic for fail-closed .pfx PDF signing.
// Imported by src/utils/pfxSign.js (browser) and automated unit tests (Node.js).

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

/**
 * Guarantee: an unsigned PDF that visually claims "DIGITALLY SIGNED" or whose
 * document type requires .pfx signing is NEVER downloaded when signing fails.
 */
export async function executeSaveWithOptionalPfx({
  doc,
  filename,
  docType,
  opts = {},
  getStatusImpl,
  fetchImpl,
  buildAuthHeadersImpl = () => ({ 'Content-Type': 'application/json' }),
  downloadSignedImpl,
  notifyImpl = () => {},
}) {
  const targetKey = normalizePfxTargetKey(docType);
  const visuallyMarkedSigned = doc?.__sdVisualSigned === true;
  const status = await getStatusImpl();
  const signingRequired = visuallyMarkedSigned || !!(status?.configured && status?.enabled && status?.targets?.[targetKey]);

  if (!signingRequired) {
    doc.save(filename);
    return { signed: false, blocked: false, signedBlob: null };
  }

  if (!status?.configured || !status?.enabled || !status?.targets?.[targetKey]) {
    const errMsg = 'Document was rendered as DIGITALLY SIGNED, but .pfx signing is not active. Re-open preview and retry, or disable signing in Settings → Security.';
    notifyImpl(errMsg, 'error', 6500);
    return { signed: false, blocked: true, error: errMsg, signedBlob: null };
  }

  try {
    const ab = doc.output('arraybuffer');
    const pdfBase64 = arrayBufferToBase64(ab);
    const r = await fetchImpl('/api/pdf/sign-pfx', {
      method: 'POST',
      credentials: 'same-origin',
      headers: buildAuthHeadersImpl(),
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
      const signedBlob = downloadSignedImpl(j.signedBase64, filename);
      notifyImpl(`PDF digitally signed (.pfx): ${j.signer || 'DSC'}`, 'success', 3200);
      return { signed: true, blocked: false, signer: j.signer, signedBlob };
    }
    const errMsg = j?.error
      || (j?.skipped ? 'Server skipped .pfx signing while signing is enabled.' : `Signing server returned HTTP ${r.status}`);
    notifyImpl(`PDF download blocked — .pfx signing failed (${errMsg}). Fix certificate in Settings → Security or disable signing.`, 'error', 7000);
    return { signed: false, blocked: true, error: errMsg, signedBlob: null };
  } catch (e) {
    const errMsg = e?.message || 'Signing server unreachable';
    notifyImpl(`PDF download blocked — .pfx signing failed (${errMsg}). Fix certificate or disable signing in Settings → Security.`, 'error', 7000);
    return { signed: false, blocked: true, error: errMsg, signedBlob: null };
  }
}
