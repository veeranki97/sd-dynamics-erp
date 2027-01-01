/**
 * Phase 1 Critical Reliability & Integrity Regression Suite (Round 2)
 *
 * Covers:
 *   Fix 1 — Digital signature integrity + INDEPENDENT cryptographic PKCS#7 /ByteRange verification & tamper test
 *   Fix 2 — DPAPI fail-closed behaviour on Windows (never persists or returns plaintext on error)
 *   Fix 3 — REAL readLockedMonthsStrict() tests incl. SQLite-only mode & boot meta guard
 *   Fix 4 — Check My Books reliability (never reports clean on failed fetch; profile-scoped duplicates)
 *   Item 4 — Work Order costing (inactive filter, CN sign, gross vs taxable, openPO) & MSME Sec 43B(h) ageing
 *
 * Run: node scripts/phase1-reliability-test.mjs
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import forge from 'node-forge';
import { PDFDocument } from 'pdf-lib';

import { executeSaveWithOptionalPfx } from '../src/utils/pfxSignCore.js';
import { signPdfBufferWithPfx, inspectPfxBuffer } from '../src/utils/pfxPdfSigner.js';
import { _protectSecretWithRunner, isProtectedSecret, revealSecret } from '../src/utils/secretStore.js';
import { readLockedMonthsStrict } from '../src/utils/periodLockStrict.js';
import { evaluateBooksHealth } from '../src/utils/booksHealthCheck.js';
import { calcWOUsage } from '../src/utils/workOrder.js';
import { computeMsmeAgeing, isMicroOrSmallMsme, msmeStatutoryDays } from '../src/utils/msmeAgeing.js';

let passed = 0;
const okAsync = async (name, fn) => {
  await fn();
  passed++;
  console.log('  ✓ ' + name);
};

// Generate an ephemeral self-signed PKCS#12 (.pfx) purely in memory for tests
function makeTestPfx(password = 'test-pass-123') {
  const keys = forge.pki.rsa.generateKeyPair(1024);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '01';
  cert.validity.notBefore = new Date(Date.now() - 86400000);
  cert.validity.notAfter = new Date(Date.now() + 86400000 * 30);
  const attrs = [
    { name: 'commonName', value: 'Test Signer' },
    { name: 'organizationName', value: 'Test Org' },
    { name: 'countryName', value: 'IN' },
  ];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  const asn1 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], password, { algorithm: '3des' });
  const der = forge.asn1.toDer(asn1).getBytes();
  return Buffer.from(der, 'binary');
}

/**
 * Independently verifies a signed PDF's PKCS#7 /ByteRange digest AND RSA signature
 * using Node's native crypto module + node-forge ASN.1 parser.
 */
function verifyPdfSignatureIndependently(signedBuf) {
  const latin = signedBuf.toString('latin1');
  const brMatch = latin.match(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/);
  if (!brMatch) throw new Error('Missing /ByteRange in signed PDF');
  const [a, b, c, d] = brMatch.slice(1).map(Number);

  // Extract signed content bytes strictly excluding the /Contents <...> hex gap
  const signedData = Buffer.concat([
    signedBuf.subarray(a, a + b),
    signedBuf.subarray(c, c + d),
  ]);

  // Extract PKCS#7 hex payload between '<' and '>' in the byte-range gap
  const gapStr = signedBuf.subarray(a + b, c).toString('latin1');
  const hexMatch = gapStr.match(/<([0-9A-Fa-f]+)>/);
  if (!hexMatch) throw new Error('Missing hex /Contents inside /ByteRange gap');
  const hexClean = hexMatch[1].replace(/00+$/, '');
  const derBytes = Buffer.from(hexClean.length % 2 ? hexClean + '0' : hexClean, 'hex');

  const p7Asn1 = forge.asn1.fromDer(forge.util.createBuffer(derBytes.toString('binary'), 'raw'));
  // SignedData content is [0] EXPLICIT inside ContentInfo
  const contentInfoSeq = p7Asn1.value;
  const signedDataObj = contentInfoSeq[1].value[0];
  const sdFields = signedDataObj.value; // [version, digestAlgos, contentInfo, certs[0], signerInfos]
  const certsField = sdFields.find((f) => f.tagClass === forge.asn1.Class.CONTEXT_SPECIFIC && f.type === 0);
  assert.ok(certsField && certsField.value.length > 0, 'Embedded signer certificate missing');
  const signerCert = forge.pki.certificateFromAsn1(certsField.value[0]);

  const signerInfosSet = sdFields[sdFields.length - 1];
  const signerInfoSeq = signerInfosSet.value[0].value;
  const authAttrsNode = signerInfoSeq.find((f) => f.tagClass === forge.asn1.Class.CONTEXT_SPECIFIC && f.type === 0);
  assert.ok(authAttrsNode, 'Authenticated attributes missing from SignerInfo');

  // Find embedded messageDigest attribute (OID 1.2.840.113549.1.9.4)
  let embeddedDigest = null;
  for (const attr of authAttrsNode.value) {
    const oid = forge.asn1.derToOid(attr.value[0].value);
    if (oid === forge.pki.oids.messageDigest) {
      embeddedDigest = Buffer.from(attr.value[1].value[0].value, 'binary');
    }
  }
  assert.ok(embeddedDigest && embeddedDigest.length > 0, 'Embedded messageDigest attribute missing');

  // 1. Independently compute SHA-256 (or SHA-1) over PDF ByteRange bytes
  const algo = embeddedDigest.length === 32 ? 'sha256' : 'sha1';
  const actualDigest = crypto.createHash(algo).update(signedData).digest();
  assert.equal(actualDigest.toString('hex'), embeddedDigest.toString('hex'), 'PDF ByteRange digest mismatch — file was tampered!');

  // 2. Independently verify RSA signature over DER-encoded authenticatedAttributes (SET OF, tag 0x31)
  const setOfAttrs = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SET, true, authAttrsNode.value);
  const attrsDer = Buffer.from(forge.asn1.toDer(setOfAttrs).getBytes(), 'binary');
  const sigOctet = signerInfoSeq[signerInfoSeq.length - 1];
  const sigBytes = Buffer.from(sigOctet.value, 'binary');
  const pubKeyPem = forge.pki.publicKeyToPem(signerCert.publicKey);
  const verifyAlgo = algo === 'sha256' ? 'RSA-SHA256' : 'RSA-SHA1';
  const verified = crypto.createVerify(verifyAlgo).update(attrsDer).verify(pubKeyPem, sigBytes);
  assert.equal(verified, true, 'Cryptographic RSA signature verification failed!');

  return {
    verified,
    byteRange: [a, b, c, d],
    digestHex: actualDigest.toString('hex'),
    signerCN: signerCert.subject.getField('CN')?.value || '',
  };
}

function makeFakeJsPdf({ visualSigned = false, bytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]) } = {}) {
  const calls = { saved: 0 };
  return {
    calls,
    __sdVisualSigned: visualSigned,
    __sdPfxSigRect: { page: 1, x: 100, y: 200, w: 60, h: 20, pageW: 210, pageH: 297 },
    output(kind) {
      if (kind === 'arraybuffer') return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      return bytes;
    },
    save() {
      calls.saved++;
    },
  };
}

console.log('\n--- Phase 1 Reliability & Integrity Suite (Round 2) ---');

// Fix 1 tests + Item 2 independent PKCS#7 verification & tamper detection
const testPfx = makeTestPfx('secret-pw');
const basePdfDoc = await PDFDocument.create();
basePdfDoc.addPage([595, 842]);
const basePdfBytes = Buffer.from(await basePdfDoc.save());

await okAsync('Fix 1a + Item 2: independent crypto verification of /ByteRange digest & RSA signature passes', async () => {
  const info = inspectPfxBuffer(testPfx, 'secret-pw');
  assert.equal(info.subjectCN, 'Test Signer');
  const out = await signPdfBufferWithPfx(basePdfBytes, testPfx, 'secret-pw', {
    reason: 'Independent verify test',
    sigRect: { page: 1, x: 130, y: 240, w: 60, h: 20, pageW: 210, pageH: 297 },
  });
  const check = verifyPdfSignatureIndependently(out.signedBuf);
  assert.equal(check.verified, true);
  assert.equal(check.signerCN, 'Test Signer');

  // Tamper test: flip 1 byte inside signed range [a, a+b) — verifier MUST fail!
  const tampered = Buffer.from(out.signedBuf);
  tampered[Math.min(10, check.byteRange[1] - 1)] ^= 0x01;
  assert.throws(
    () => verifyPdfSignatureIndependently(tampered),
    /digest mismatch|tampered/i,
    '1-byte tamper inside signed range must fail cryptographic verification'
  );
});

await okAsync('Fix 1b: wrong .pfx password rejects cleanly', async () => {
  await assert.rejects(() => signPdfBufferWithPfx(basePdfBytes, testPfx, 'wrong-pw'), /password|parse/i);
});

await okAsync('Fix 1c: corrupt .pfx buffer rejects cleanly', async () => {
  await assert.rejects(
    () => signPdfBufferWithPfx(basePdfBytes, Buffer.from('not-a-real-pfx-at-all-1234567890-padding'), 'pw'),
    /Invalid|parse/i
  );
});

const activeStatus = {
  configured: true,
  enabled: true,
  certLocation: 'India',
  subjectEmail: 'a@b.com',
  targets: { invoice: true },
};

await okAsync('Fix 1d: signing success downloads signed PDF and never calls unsigned save()', async () => {
  const doc = makeFakeJsPdf({ visualSigned: true, bytes: basePdfBytes });
  let downloaded = false;
  const res = await executeSaveWithOptionalPfx({
    doc,
    filename: 'inv.pdf',
    docType: 'invoice',
    getStatusImpl: async () => activeStatus,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, skipped: false, signer: 'Test Signer', signedBase64: basePdfBytes.toString('base64') }),
    }),
    downloadSignedImpl: () => { downloaded = true; return new Blob([basePdfBytes]); },
    notifyImpl: () => {},
  });
  assert.equal(res.signed, true);
  assert.equal(res.blocked, false);
  assert.equal(downloaded, true);
  assert.equal(doc.calls.saved, 0);
});

await okAsync('Fix 1e: signing server error blocks download (never saves visually signed unsigned PDF)', async () => {
  const doc = makeFakeJsPdf({ visualSigned: true });
  const notes = [];
  const res = await executeSaveWithOptionalPfx({
    doc,
    filename: 'inv.pdf',
    docType: 'invoice',
    getStatusImpl: async () => activeStatus,
    fetchImpl: async () => ({
      ok: false,
      status: 500,
      json: async () => ({ ok: false, error: 'Incorrect .pfx password' }),
    }),
    notifyImpl: (m, level) => notes.push({ m, level }),
  });
  assert.equal(res.signed, false);
  assert.equal(res.blocked, true);
  assert.equal(doc.calls.saved, 0);
  assert.ok(notes.some(n => n.level === 'error'));
});

await okAsync('Fix 1f: signing server unavailable blocks download', async () => {
  const doc = makeFakeJsPdf({ visualSigned: true });
  const res = await executeSaveWithOptionalPfx({
    doc,
    filename: 'inv.pdf',
    docType: 'invoice',
    getStatusImpl: async () => activeStatus,
    fetchImpl: async () => { throw new Error('ECONNREFUSED'); },
    notifyImpl: () => {},
  });
  assert.equal(res.signed, false);
  assert.equal(res.blocked, true);
  assert.equal(doc.calls.saved, 0);
});

await okAsync('Fix 1g: visually signed doc with disabled status STILL blocks download', async () => {
  const doc = makeFakeJsPdf({ visualSigned: true });
  const res = await executeSaveWithOptionalPfx({
    doc,
    filename: 'inv.pdf',
    docType: 'invoice',
    getStatusImpl: async () => ({ configured: false, enabled: false, targets: {} }),
    notifyImpl: () => {},
  });
  assert.equal(res.blocked, true);
  assert.equal(doc.calls.saved, 0);
});

await okAsync('Fix 1h: unsigned doc when signing disabled downloads normally', async () => {
  const doc = makeFakeJsPdf({ visualSigned: false });
  const res = await executeSaveWithOptionalPfx({
    doc,
    filename: 'inv.pdf',
    docType: 'invoice',
    getStatusImpl: async () => ({ configured: false, enabled: false, targets: {} }),
    notifyImpl: () => {},
  });
  assert.equal(res.signed, false);
  assert.equal(res.blocked, false);
  assert.equal(doc.calls.saved, 1);
});

// Fix 2 tests (DPAPI fail-closed)
await okAsync('Fix 2a: Windows DPAPI null result throws (never returns plaintext)', async () => {
  assert.throws(
    () => _protectSecretWithRunner('top-secret', { platform: 'win32', runDpapiFn: () => null }),
    /DPAPI.*NOT saved/i
  );
});

await okAsync('Fix 2b: Windows DPAPI thrown error throws (never returns plaintext)', async () => {
  assert.throws(
    () => _protectSecretWithRunner('top-secret', {
      platform: 'win32',
      runDpapiFn: () => { throw new Error('boom'); },
    }),
    /DPAPI.*NOT saved/i
  );
});

await okAsync('Fix 2c: Windows DPAPI success returns dpapi:v1: prefixed value and is idempotent', async () => {
  const enc = _protectSecretWithRunner('my-secret', { platform: 'win32', runDpapiFn: () => 'QUJDREVG' });
  assert.equal(enc, 'dpapi:v1:QUJDREVG');
  assert.equal(isProtectedSecret(enc), true);
  assert.equal(_protectSecretWithRunner(enc, { platform: 'win32', runDpapiFn: () => { throw new Error('must not re-encrypt'); } }), enc);
});

await okAsync('Fix 2d: non-Windows dev path stays explicitly separated & legacy plaintext reveal works', async () => {
  assert.equal(_protectSecretWithRunner('dev-pass', { platform: 'linux', runDpapiFn: () => null }), 'dev-pass');
  assert.equal(revealSecret('legacy-plaintext'), 'legacy-plaintext');
});

// Fix 3 + Item 1 tests (REAL readLockedMonthsStrict — SQLite-only + JSON + boot guard)
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-pl-test-'));
try {
  await okAsync('Fix 3a: missing meta.json & no SQLite row allows fresh install', async () => {
    assert.deepEqual(readLockedMonthsStrict({ metaFilePath: path.join(tmpDir, 'missing.json') }), []);
  });

  await okAsync('Fix 3b: SQLite-only mode (SD_JSON_MIRROR=0) enforces lockedMonths even when meta.json is absent/stale', async () => {
    const staleJson = path.join(tmpDir, 'stale.json');
    fs.writeFileSync(staleJson, JSON.stringify({ lockedMonths: [] }));
    const res = readLockedMonthsStrict({
      metaFilePath: staleJson,
      sqliteReady: true,
      sqliteGetMeta: () => ({ lockedMonths: ['2026-10', '2026-11'] }),
    });
    assert.deepEqual(res, ['2026-10', '2026-11']);
  });

  await okAsync('Fix 3c: SQLite read error fails closed (never falls back to stale meta.json)', async () => {
    const openJson = path.join(tmpDir, 'open.json');
    fs.writeFileSync(openJson, JSON.stringify({ lockedMonths: [] }));
    assert.throws(() => readLockedMonthsStrict({
      metaFilePath: openJson,
      sqliteReady: true,
      sqliteGetMeta: () => { throw new Error('SQLITE_BUSY'); },
    }), /SQLite/i);
  });

  await okAsync('Fix 3d: corrupt meta.json fails closed when SQLite has no row', async () => {
    const p = path.join(tmpDir, 'corrupt.json');
    fs.writeFileSync(p, '{bad json!!!');
    assert.throws(() => readLockedMonthsStrict({ metaFilePath: p, sqliteReady: true, sqliteGetMeta: () => null }));
  });

  await okAsync('Fix 3e: non-array lockedMonths fails closed in both SQLite and JSON', async () => {
    assert.throws(() => readLockedMonthsStrict({
      metaFilePath: path.join(tmpDir, 'missing.json'),
      sqliteReady: true,
      sqliteGetMeta: () => ({ lockedMonths: '2026-11' }),
    }));
    const p = path.join(tmpDir, 'badtype.json');
    fs.writeFileSync(p, JSON.stringify({ lockedMonths: '2026-11' }));
    assert.throws(() => readLockedMonthsStrict({ metaFilePath: p }));
  });

  await okAsync('Fix 3f: server.js uses shared readLockedMonthsStrict & guards corrupt meta.json on boot', async () => {
    const srv = fs.readFileSync(path.join(process.cwd(), 'server.js'), 'utf8');
    assert.ok(srv.includes("from './src/utils/periodLockStrict.js'"));
    assert.ok(srv.includes("sqliteGet('meta', 'app')"));
    assert.ok(srv.includes('refusing to overwrite'));
    assert.ok(srv.includes('period-lock-unavailable'));
  });
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// Fix 4 tests (Check My Books reliability & profile scoping)
await okAsync('Fix 4a: failed bills/receipts/journals NEVER report allPassed', async () => {
  for (const col of ['bills', 'receipts', 'journals']) {
    const r = evaluateBooksHealth({
      bills: [],
      receipts: [],
      journals: [],
      failures: [{ collection: col, error: 'HTTP 500' }],
    });
    assert.equal(r.incomplete, true);
    assert.equal(r.allPassed, false);
    assert.equal(r.failures[0].collection, col);
  }
});

await okAsync('Fix 4b: clean loaded collections report allPassed = true', async () => {
  const r = evaluateBooksHealth({
    bills: [{ id: 'b1', invoiceNumber: 'SD/2026-27/001', profileGstin: '37AAA', status: 'unpaid' }],
    receipts: [],
    journals: [{ id: 'j1', entries: [{ debit: 100, credit: 0 }, { debit: 0, credit: 100 }] }],
    failures: [],
  });
  assert.equal(r.incomplete, false);
  assert.equal(r.allPassed, true);
});

await okAsync('Fix 4c: duplicate invoice check respects business/GST profile boundaries', async () => {
  const r = evaluateBooksHealth({
    bills: [
      { id: 'b1', invoiceNumber: 'SD/2026-27/001', profileGstin: '37AAAAA0000A1Z1', status: 'unpaid' },
      { id: 'b2', invoiceNumber: 'SD/2026-27/001', profileGstin: '36BBBBB0000B1Z2', status: 'unpaid' },
      { id: 'b3', invoiceNumber: 'SD/2026-27/002', profileGstin: '37AAAAA0000A1Z1', status: 'unpaid' },
      { id: 'b4', invoiceNumber: 'SD/2026-27/002', profileGstin: '37AAAAA0000A1Z1', status: 'unpaid' },
    ],
    receipts: [],
    journals: [],
    failures: [],
  });
  assert.equal(r.dupInvNums.length, 1);
  assert.equal(r.dupInvNums[0].num, 'SD/2026-27/002');
});

await okAsync('Fix 4d: flags failed GL bills, unbalanced journals, and reversed receipt still on Cash Book', async () => {
  const r = evaluateBooksHealth({
    bills: [{ id: 'b1', invoiceNumber: 'SD/1', glStatus: 'failed', status: 'unpaid' }],
    receipts: [{ id: 'r1', receiptNumber: 'REC/1', isReversed: true }],
    journals: [
      { id: 'j1', refLabel: 'REC/1', entries: [{ accountCode: '1210', debit: 500, credit: 0 }, { accountCode: '1300', debit: 0, credit: 499 }] },
    ],
    failures: [],
  });
  assert.equal(r.allPassed, false);
  assert.equal(r.failedGlBills.length, 1);
  assert.equal(r.unbalanced.length, 1);
  assert.equal(r.strayReversedCash.length, 1);
});

// Item 4 tests — Work Order costing & MSME Sec 43B(h) ageing
await okAsync('Item 4a: WO costing excludes cancelled/deleted docs, nets CN, separates taxable vs gross & openPO', async () => {
  const wo = { id: 'wo_1', woNumber: 'WO-001', approvedBudget: 200000, items: [] };
  const bills = [
    { id: 'ti_1', workOrderId: 'wo_1', invoiceType: 'tax-invoice', status: 'unpaid', totalAmount: 118000, taxableAmount: 100000, data: { items: [] } },
    { id: 'cn_1', workOrderId: 'wo_1', invoiceType: 'credit-note', status: 'unpaid', totalAmount: 11800, taxableAmount: 10000, data: { items: [] } },
  ];
  const pos = [
    { id: 'po_1', workOrderId: 'wo_1', status: 'issued', total: 50000, billedAmount: 20000 },
    { id: 'po_c', workOrderId: 'wo_1', status: 'cancelled', total: 99999 },
  ];
  const purchases = [
    { id: 'p_1', workOrderId: 'wo_1', totalAmount: 23600, taxableAmount: 20000, totalTax: 3600 },
    { id: 'p_del', workOrderId: 'wo_1', status: 'cancelled', totalAmount: 50000 },
  ];
  const expenses = [
    { id: 'e_1', workOrderId: 'wo_1', amount: 11800, gstAmount: 1800, amountIncludesGst: true },
    { id: 'e_del', workOrderId: 'wo_1', deleted: true, amount: 40000 },
  ];
  const u = calcWOUsage(wo, bills, pos, purchases, expenses);
  assert.equal(u.billedAmount, 106200);
  assert.equal(u.billedTaxable, 90000);
  assert.equal(u.committedCost, 50000);
  assert.equal(u.openPO, 30000);
  assert.equal(u.purchaseCost, 23600);
  assert.equal(u.purchaseCostTaxable, 20000);
  assert.equal(u.expenseCost, 11800);
  assert.equal(u.expenseCostTaxable, 10000);
  assert.equal(u.actualCost, 35400);
  assert.equal(u.actualCostTaxable, 30000);
  assert.equal(u.margin, 70800);
  assert.equal(u.marginTaxable, 60000);
});

await okAsync('Item 4b: MSME Sec 43B(h) applies ONLY to Micro/Small with 15d vs max 45d & delivery date', async () => {
  assert.equal(isMicroOrSmallMsme({ msmeType: 'Micro' }), true);
  assert.equal(isMicroOrSmallMsme({ msmeType: 'Small' }), true);
  assert.equal(isMicroOrSmallMsme({ msmeType: 'Medium' }), false);
  assert.equal(isMicroOrSmallMsme({}), false);
  assert.equal(msmeStatutoryDays({}), 15);
  assert.equal(msmeStatutoryDays({ hasWrittenAgreement: true, agreedCreditDays: 60 }), 45);
  assert.equal(msmeStatutoryDays({ hasWrittenAgreement: true, agreedCreditDays: 30 }), 30);

  const res = computeMsmeAgeing([
    { id: 'm1', msmeType: 'Micro', hasWrittenAgreement: false, date: '2026-12-01', totalAmount: 10000 }, // 30d > 15d -> overdue 43B(h)
    { id: 's1', msmeType: 'Small', hasWrittenAgreement: true, agreedCreditDays: 45, acceptanceDate: '2026-12-01', totalAmount: 20000 }, // 30d <= 45d -> NOT overdue
    { id: 'med', msmeType: 'Medium', date: '2026-10-01', totalAmount: 50000 }, // 91d, NOT 43B(h)
    { id: 'reg', date: '2026-10-01', totalAmount: 40000 }, // non-MSME, NOT 43B(h)
    { id: 'canc', msmeType: 'Micro', status: 'cancelled', date: '2026-10-01', totalAmount: 99999 }, // excluded
  ], '2026-12-31T00:00:00Z');

  assert.equal(res.totalOutstanding, 120000);
  assert.equal(res.sec43bh.overdueCount, 1);
  assert.equal(res.sec43bh.atRiskAmount, 10000);
  assert.equal(res.sec43bh.overdueBills[0].id, 'm1');
  assert.equal(res.sec43bh.overdueBills[0].limitDays, 15);
  assert.equal(res.sec43bh.nonMsmeOutstanding, 90000);
});

console.log(`\n${passed} Phase 1 (Round 2) reliability assertions passed.`);
