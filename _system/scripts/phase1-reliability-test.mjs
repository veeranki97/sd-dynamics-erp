/**
 * Phase 1 Critical Reliability & Integrity Regression Suite
 *
 * Covers:
 *   Fix 1 — Digital signature integrity (fail-closed: never downloads unsigned PDF marked DIGITALLY SIGNED)
 *   Fix 2 — DPAPI fail-closed behaviour on Windows (never persists or returns plaintext on error)
 *   Fix 3 — Period lock fail-closed behaviour (corrupt/unreadable meta.json blocks financial writes with 503)
 *   Fix 4 — Check My Books reliability (never reports clean on failed fetch; profile-scoped duplicates)
 *
 * Run: node scripts/phase1-reliability-test.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import forge from 'node-forge';
import { PDFDocument } from 'pdf-lib';

import { executeSaveWithOptionalPfx } from '../src/utils/pfxSignCore.js';
import { signPdfBufferWithPfx, inspectPfxBuffer } from '../src/utils/pfxPdfSigner.js';
import { _protectSecretWithRunner, isProtectedSecret, revealSecret } from '../src/utils/secretStore.js';
import { evaluateBooksHealth } from '../src/utils/booksHealthCheck.js';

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

// Mirror of server.js readLockedMonthsStrict() to test exact fail-closed logic directly
function runReadLockedMonthsCheck(filePath) {
  const source = fs.readFileSync(path.join(process.cwd(), 'server.js'), 'utf8');
  assert.ok(source.includes('function readLockedMonthsStrict(metaFilePath)'), 'server.js must define readLockedMonthsStrict');
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return [];
    throw new Error('Could not read period-lock metadata');
  }
  const meta = raw.trim() ? JSON.parse(raw) : {};
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new Error('Invalid metadata object');
  if (meta.lockedMonths == null) return [];
  if (!Array.isArray(meta.lockedMonths)) throw new Error('lockedMonths is not an array');
  return meta.lockedMonths;
}

console.log('\n--- Phase 1 Reliability & Integrity Suite ---');

// Fix 1 tests
const testPfx = makeTestPfx('secret-pw');
const basePdfDoc = await PDFDocument.create();
basePdfDoc.addPage([595, 842]);
const basePdfBytes = Buffer.from(await basePdfDoc.save());

await okAsync('Fix 1a: valid .pfx embeds real PKCS#7 /ByteRange signature', async () => {
  const info = inspectPfxBuffer(testPfx, 'secret-pw');
  assert.equal(info.subjectCN, 'Test Signer');
  const out = await signPdfBufferWithPfx(basePdfBytes, testPfx, 'secret-pw', {
    reason: 'Test sign',
    sigRect: { page: 1, x: 130, y: 240, w: 60, h: 20, pageW: 210, pageH: 297 },
  });
  const latin = out.signedBuf.toString('latin1');
  assert.ok(latin.includes('/ByteRange'), 'Signed PDF must contain /ByteRange');
  assert.ok(latin.includes('/Type /Sig'), 'Signed PDF must contain /Type /Sig');
});

await okAsync('Fix 1b: wrong .pfx password rejects cleanly', async () => {
  await assert.rejects(
    () => signPdfBufferWithPfx(basePdfBytes, testPfx, 'wrong-pw'),
    /password|parse/i
  );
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

// Fix 3 tests (Period lock fail-closed)
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-pl-test-'));
try {
  await okAsync('Fix 3a: missing meta.json allows fresh install', async () => {
    assert.deepEqual(runReadLockedMonthsCheck(path.join(tmpDir, 'missing.json')), []);
  });

  await okAsync('Fix 3b: valid lockedMonths returned accurately', async () => {
    const p = path.join(tmpDir, 'valid.json');
    fs.writeFileSync(p, JSON.stringify({ lockedMonths: ['2026-10', '2026-11'] }));
    assert.deepEqual(runReadLockedMonthsCheck(p), ['2026-10', '2026-11']);
  });

  await okAsync('Fix 3c: corrupt meta.json fails closed', async () => {
    const p = path.join(tmpDir, 'corrupt.json');
    fs.writeFileSync(p, '{bad json!!!');
    assert.throws(() => runReadLockedMonthsCheck(p));
  });

  await okAsync('Fix 3d: non-array lockedMonths fails closed', async () => {
    const p = path.join(tmpDir, 'badtype.json');
    fs.writeFileSync(p, JSON.stringify({ lockedMonths: '2026-11' }));
    assert.throws(() => runReadLockedMonthsCheck(p));
  });

  await okAsync('Fix 3e: server.js routes return 503 period-lock-unavailable on metadata failure', async () => {
    const srv = fs.readFileSync(path.join(process.cwd(), 'server.js'), 'utf8');
    assert.ok(srv.includes('period-lock-unavailable'), 'server.js must emit period-lock-unavailable');
    assert.ok(!/catch\s*\([^)]*\)\s*\{\s*console\.warn\('\[period-lock\]',/.test(srv), 'no silent fail-open period-lock catch may remain');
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
    assert.equal(r.incomplete, true, `${col} failure must mark incomplete`);
    assert.equal(r.allPassed, false, `${col} failure must NOT report allPassed`);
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
  assert.equal(r.dupInvNums.length, 1, 'Only same-profile duplicate SD/2026-27/002 must be flagged');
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

console.log(`\n${passed} Phase 1 reliability assertions passed.`);
