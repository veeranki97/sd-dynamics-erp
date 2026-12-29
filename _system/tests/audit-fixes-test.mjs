// End-to-end API & unit regression tests for the v2.5.18 audit fixes.
// Runs against an isolated temp SD_DATA_DIR — NEVER touches live data/.
import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { computeMsmeAgeing } from '../src/utils/msmeAgeing.js';
import { suggestGstRateForDate } from '../src/utils/hsnRates.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sysDir = path.resolve(__dirname, '..');
const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-audit-test-'));
const port = 48950 + Math.floor(Math.random() * 500);
const base = `http://127.0.0.1:${port}`;

async function waitForServer(timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${base}/api/version`);
      if (r.ok) return;
    } catch { /* retrying */ }
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('Server did not start in time');
}

async function req(urlPath, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  const r = await fetch(`${base}${urlPath}`, { ...opts, headers });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* raw */ }
  return { status: r.status, json, text };
}

let child;
let passed = 0;
function ok(name) { passed++; console.log(`  ✓ ${name}`); }

try {
  // Pure unit checks first
  const ageing = computeMsmeAgeing([
    { id: 'p1', supplierName: 'A', date: '2026-10-01', totalAmount: 10000, paymentStatus: 'Unpaid' },
    { id: 'p2', supplierName: 'B', date: '2026-11-20', totalAmount: 5000, paymentStatus: 'Partial', paidAmount: 2000 },
    { id: 'p3', supplierName: 'C', date: '2026-10-01', totalAmount: 8000, paymentStatus: 'Paid' },
  ], '2026-12-29');
  assert.strictEqual(ageing.overdue45Count, 1);
  assert.strictEqual(ageing.buckets.over45, 10000);
  assert.strictEqual(ageing.dueSoonCount, 1);
  assert.strictEqual(ageing.buckets.d31_45, 3000);
  ok('MSME 45-day / Sec 43B(h) ageing buckets & partial exclusion');

  const legacyPost = suggestGstRateForDate('4801', '2026-01-10');
  assert.strictEqual(legacyPost?.legacyRate, true);
  const legacyPre = suggestGstRateForDate('4801', '2025-08-01');
  assert.strictEqual(legacyPre?.legacyRate, false);
  ok('Date-effective GST rate suggestion flags legacy 12%/28% post-reform');

  // Spawn isolated server
  child = spawn(process.execPath, ['server.js'], {
    cwd: sysDir,
    env: { ...process.env, SD_DATA_DIR: tmpData, PORT: String(port), SD_PORT: String(port), SD_BIND: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  child.stderr.on('data', d => { serverErr += String(d); });
  await waitForServer();

  // 1) P2 #20: GET /api/gsp/last reachable
  const gsp = await req('/api/gsp/last');
  assert.strictEqual(gsp.status, 200, `Expected 200 for /api/gsp/last, got ${gsp.status}`);
  ok('GET /api/gsp/last returns 200 (above SPA catch-all)');

  // 2) P2 #19: negative expense & receipt rejected
  const negExp = await req('/api/expenses', { method: 'POST', body: JSON.stringify({ date: '2026-12-01', description: 'Bad', amount: -900 }) });
  assert.strictEqual(negExp.status, 400);
  const negRcp = await req('/api/receipts', { method: 'POST', body: JSON.stringify({ date: '2026-12-01', amount: -500 }) });
  assert.strictEqual(negRcp.status, 400);
  ok('Negative expense & receipt rejected with HTTP 400');

  // 3) P0 #1, #2 & P2 #16-#18: Payroll process + hourly OT (₹2,000) + PT + ESI on monthly wage
  const empRes = await req('/api/hrm/employees', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Test Worker', employeeCode: 'EMP001',
      basic: 26000, hra: 0, da: 0, allowances: 0,
      pfApplicable: true, esiApplicable: true, state: 'Telangana',
      status: 'Active',
    }),
  });
  assert.strictEqual(empRes.status, 200);
  const empId = empRes.json.id;
  await req('/api/hrm/attendance', {
    method: 'POST',
    body: JSON.stringify({
      year: 2026, month: 12,
      rows: [{ empId, payableDays: 31, otHours: 8, days: { D1: 'P' } }],
    }),
  });
  const payRes = await req('/api/hrm/payroll/process', {
    method: 'POST',
    body: JSON.stringify({ year: 2026, month: 12 }),
  });
  assert.strictEqual(payRes.status, 200, `Payroll failed: ${payRes.text}`);
  const row = payRes.json.rows[0];
  assert.strictEqual(row.otPay, 2000, `Expected OT ₹2000 for 8h on ₹26k/26/8*2, got ${row.otPay}`);
  assert.strictEqual(row.esiEE, 0, `Monthly wage ₹26k > ₹21k cap → ESI must be 0, got ${row.esiEE}`);
  assert.strictEqual(row.professionalTax, 200, `Expected Telangana PT ₹200 on ₹28k gross, got ${row.professionalTax}`);
  ok(`Payroll processed HTTP 200, OT=₹${row.otPay}, ESI=₹${row.esiEE}, PT=₹${row.professionalTax}`);

  // 4) P0 #7: Locked month blocks bill delete, expense delete & new receipt
  const billOct = await req('/api/bills', {
    method: 'POST',
    body: JSON.stringify({ id: 'bill_oct_1', invoiceNumber: 'INV/26-27/001', invoiceDate: '2026-10-15', clientName: 'Acme', totalAmount: 1180, invoiceType: 'tax-invoice', status: 'unpaid', data: { details: { invoiceNumber: 'INV/26-27/001', invoiceDate: '2026-10-15' }, items: [{ name: 'Svc', quantity: 1, rate: 1000, taxPercent: 18 }] } }),
  });
  assert.strictEqual(billOct.status, 200);
  const expOct = await req('/api/expenses', {
    method: 'POST',
    body: JSON.stringify({ id: 'exp_oct_1', date: '2026-10-15', description: 'Fuel', amount: 500 }),
  });
  assert.strictEqual(expOct.status, 200);
  const lockRes = await req('/api/period-lock', {
    method: 'POST',
    body: JSON.stringify({ month: '2026-10', locked: true }),
  });
  assert.strictEqual(lockRes.status, 200);
  const delBillOct = await req('/api/bills/bill_oct_1', { method: 'DELETE' });
  assert.strictEqual(delBillOct.status, 403);
  const delExpOct = await req('/api/expenses/exp_oct_1', { method: 'DELETE' });
  assert.strictEqual(delExpOct.status, 403);
  const rcpOct = await req('/api/receipts', { method: 'POST', body: JSON.stringify({ date: '2026-10-20', amount: 100 }) });
  assert.strictEqual(rcpOct.status, 403);
  ok('Period lock blocks bill delete, expense delete & receipt create in locked month');

  // 5) P1 #8: LAN access refused without PIN
  const lanNoPin = await req('/api/control-panel/set-lan-access', { method: 'POST', body: JSON.stringify({ enabled: true }) });
  assert.strictEqual(lanNoPin.status, 400);
  assert.strictEqual(lanNoPin.json?.code, 'pin-required-for-lan');
  ok('LAN access refused without PIN lock');

  // 6) P1 #10: SMTP redirect guard (host change without password rejected)
  const smtpSave = await req('/api/mail/settings', { method: 'POST', body: JSON.stringify({ host: 'smtp.gmail.com', port: 465, user: 'test@example.com', pass: 'AppPass12345' }) });
  assert.strictEqual(smtpSave.status, 200);
  const smtpRedirect = await req('/api/mail/settings', { method: 'POST', body: JSON.stringify({ host: 'evil.example.net', port: 465, user: 'test@example.com' }) });
  assert.strictEqual(smtpRedirect.status, 400);
  assert.strictEqual(smtpRedirect.json?.code, 'smtp-pass-required-on-change');
  ok('SMTP password redirect blocked on host change without re-entering password');

  // 7) P0 #4 & #5: Export/import preserves PIN lock & HRM; Encrypted export/restore includes HRM
  const setPin = await req('/api/app-lock/set', { method: 'POST', body: JSON.stringify({ pin: '246810' }) });
  assert.strictEqual(setPin.status, 200);
  const verify = await req('/api/app-lock/verify', { method: 'POST', body: JSON.stringify({ pin: '246810' }) });
  assert.strictEqual(verify.status, 200);
  const sessionHdr = { 'X-SD-Session': verify.json.sessionToken };

  const expData = await req('/api/export', { headers: sessionHdr });
  assert.strictEqual(expData.status, 200);
  assert.ok(Array.isArray(expData.json.hrm?.employees) && expData.json.hrm.employees.length === 1, 'HRM employees missing from /api/export');
  const impData = await req('/api/import?overwrite=1', { method: 'POST', headers: sessionHdr, body: JSON.stringify(expData.json) });
  assert.strictEqual(impData.status, 200);
  const lockAfter = await req('/api/app-lock/status');
  assert.strictEqual(lockAfter.json?.enabled, true, 'PIN lock was wiped by import!');

  const encExp = await req('/api/backups/export-encrypted', { method: 'POST', headers: sessionHdr, body: JSON.stringify({ password: 'BackupPassword1!' }) });
  assert.strictEqual(encExp.status, 200);
  const envelope = JSON.parse(encExp.text);
  const encRest = await req('/api/backups/restore-encrypted', { method: 'POST', headers: sessionHdr, body: JSON.stringify({ password: 'BackupPassword1!', envelope }) });
  assert.strictEqual(encRest.status, 200);
  assert.strictEqual(encRest.json?.hrmRestored?.employees, 1);
  ok('Export/import & encrypted backup/restore include HRM and preserve PIN lock');

  // 8) P1 #12: PIN rate limiter applies to /api/app-lock/disable
  let saw429 = false;
  for (let i = 0; i < 8; i++) {
    const r = await req('/api/app-lock/disable', { method: 'POST', headers: sessionHdr, body: JSON.stringify({ pin: '999999' }) });
    if (r.status === 429) { saw429 = true; break; }
  }
  assert.strictEqual(saw429, true, 'Expected HTTP 429 rate limit on repeated wrong /disable attempts');
  ok('/api/app-lock/disable enforces 5-attempt rate limiter (HTTP 429)');

  console.log(`\naudit-fixes-test: ${passed} passed, 0 failed`);
} finally {
  if (child) { try { child.kill(); } catch { /* ignore */ } }
  try { fs.rmSync(tmpData, { recursive: true, force: true }); } catch { /* ignore */ }
}
