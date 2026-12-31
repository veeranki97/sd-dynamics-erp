// Server-side cryptographic PKCS#12 (.pfx / .p12) PDF signing helper (PAdES / PKCS#7 /ByteRange).
// Uses node-forge (cert inspection), pdf-lib (placeholder), and @signpdf/signpdf + @signpdf/signer-p12.
import forge from 'node-forge';
import { PDFDocument } from 'pdf-lib';
import { SignPdf } from '@signpdf/signpdf';
import { P12Signer } from '@signpdf/signer-p12';
import { pdflibAddPlaceholder } from '@signpdf/placeholder-pdf-lib';

function pickAttr(attrs, shortName, altName) {
  if (!Array.isArray(attrs)) return '';
  const hit = attrs.find(a => a?.shortName === shortName || a?.name === altName);
  return hit?.value ? String(hit.value).trim() : '';
}

/**
 * Decrypts & validates a .pfx / .p12 buffer and extracts display metadata.
 * Throws a clear user-facing Error if the file is invalid or password is wrong.
 */
export function inspectPfxBuffer(pfxBuf, password = '') {
  if (!pfxBuf || !Buffer.isBuffer(pfxBuf) || pfxBuf.length < 32) {
    throw new Error('Invalid certificate file — upload a valid .pfx or .p12 file.');
  }
  let p12;
  try {
    const der = forge.util.createBuffer(pfxBuf.toString('binary'), 'raw');
    const asn1 = forge.asn1.fromDer(der);
    p12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, String(password ?? ''));
  } catch (e) {
    const msg = String(e?.message || e);
    if (/mac|password|decrypt|padding|integrity/i.test(msg)) {
      throw new Error('Incorrect .pfx password — please check and try again.');
    }
    throw new Error('Could not parse .pfx certificate: ' + msg);
  }

  const keyBags = [
    ...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] || []),
    ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] || []),
  ];
  const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] || [];

  if (!keyBags.length) {
    throw new Error('This .pfx file does not contain a private signing key.');
  }
  const cert = certBags.find(b => b?.cert)?.cert;
  if (!cert) {
    throw new Error('This .pfx file does not contain an X.509 certificate.');
  }

  const subjectCN = pickAttr(cert.subject?.attributes, 'CN', 'commonName') || 'Unknown Subject';
  const subjectO = pickAttr(cert.subject?.attributes, 'O', 'organizationName');
  const subjectOU = pickAttr(cert.subject?.attributes, 'OU', 'organizationalUnitName');
  const subjectL = pickAttr(cert.subject?.attributes, 'L', 'localityName');
  const subjectST = pickAttr(cert.subject?.attributes, 'ST', 'stateOrProvinceName');
  const subjectC = pickAttr(cert.subject?.attributes, 'C', 'countryName');
  const subjectEmail = pickAttr(cert.subject?.attributes, 'E', 'emailAddress');
  const subjectSerial = pickAttr(cert.subject?.attributes, 'serialNumber', 'serialNumber');
  const certLocation = [subjectL, subjectST, subjectC === 'IN' ? 'India' : subjectC].filter(Boolean).join(', ');
  const issuerCN = pickAttr(cert.issuer?.attributes, 'CN', 'commonName') || 'Unknown Issuer';
  const validFrom = cert.validity?.notBefore ? new Date(cert.validity.notBefore).toISOString() : '';
  const validTo = cert.validity?.notAfter ? new Date(cert.validity.notAfter).toISOString() : '';
  const notAfterMs = cert.validity?.notAfter ? cert.validity.notAfter.getTime() : 0;
  const daysUntilExpiry = notAfterMs ? Math.floor((notAfterMs - Date.now()) / 86400000) : null;
  const isExpired = notAfterMs ? Date.now() > notAfterMs : false;

  return {
    subjectCN,
    subjectO,
    subjectOU,
    subjectL,
    subjectST,
    subjectC,
    subjectEmail,
    subjectSerial,
    certLocation,
    issuerCN,
    serialNumber: String(cert.serialNumber || '').toUpperCase(),
    validFrom,
    validTo,
    daysUntilExpiry,
    isExpired,
  };
}

/**
 * Embeds a real cryptographic PKCS#7 /ByteRange digital signature into a PDF buffer.
 * Any modification to the PDF bytes after signing invalidates the signature in Adobe Reader / Foxit.
 */
export async function signPdfBufferWithPfx(pdfBuf, pfxBuf, password = '', opts = {}) {
  if (!pdfBuf || !pdfBuf.length) throw new Error('Empty PDF buffer');
  const meta = inspectPfxBuffer(pfxBuf, password);

  const pdfDoc = await PDFDocument.load(pdfBuf, { ignoreEncryption: true });
  const pages = pdfDoc.getPages();
  const rectInfo = opts.sigRect && typeof opts.sigRect === 'object' ? opts.sigRect : null;
  let targetPage = undefined;
  let widgetRect = undefined;
  if (rectInfo && pages.length > 0 && Number(rectInfo.w) > 0 && Number(rectInfo.h) > 0) {
    const pIdx = Math.min(pages.length - 1, Math.max(0, (Number(rectInfo.page) || pages.length) - 1));
    targetPage = pages[pIdx];
    const { width: pdfW, height: pdfH } = targetPage.getSize();
    const scaleX = Number(rectInfo.pageW) > 0 ? (pdfW / Number(rectInfo.pageW)) : (72 / 25.4);
    const scaleY = Number(rectInfo.pageH) > 0 ? (pdfH / Number(rectInfo.pageH)) : (72 / 25.4);
    const x1 = Math.max(0, Math.round(Number(rectInfo.x) * scaleX));
    const x2 = Math.min(Math.round(pdfW), Math.round((Number(rectInfo.x) + Number(rectInfo.w)) * scaleX));
    const y2 = Math.min(Math.round(pdfH), Math.round(pdfH - Number(rectInfo.y) * scaleY));
    const y1 = Math.max(0, Math.round(pdfH - (Number(rectInfo.y) + Number(rectInfo.h)) * scaleY));
    if (x2 > x1 && y2 > y1) widgetRect = [x1, y1, x2, y2];
  }
  const hasCertCityState = !!(meta.subjectL || meta.subjectST);
  const effectiveLocation = hasCertCityState
    ? meta.certLocation
    : (opts.location || meta.certLocation || 'India');
  pdflibAddPlaceholder({
    ...(targetPage ? { pdfPage: targetPage } : { pdfDoc }),
    ...(widgetRect ? { widgetRect } : {}),
    reason: String(opts.reason || 'Digitally signed document').slice(0, 120),
    contactInfo: String(opts.contactInfo || meta.subjectEmail || '').slice(0, 120),
    name: String(opts.name || meta.subjectCN || 'Authorised Signatory').slice(0, 120),
    location: String(effectiveLocation).slice(0, 120),
    signatureLength: 16384,
  });

  const pdfWithPlaceholder = await pdfDoc.save({ useObjectStreams: false });
  const signer = new P12Signer(pfxBuf, { passphrase: String(password ?? '') });
  const signPdf = new SignPdf();
  const signedBuf = await signPdf.sign(Buffer.from(pdfWithPlaceholder), signer);

  return {
    signedBuf,
    signer: meta.subjectCN,
    issuer: meta.issuerCN,
    location: effectiveLocation,
    serialNumber: meta.serialNumber,
    validTo: meta.validTo,
    isExpired: meta.isExpired,
  };
}
