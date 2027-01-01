/**
 * Multi-company data isolation, payroll period-lock, WO forecast margin,
 * and SAC 9985 regression tests (runs cleanly against an isolated temp SD_DATA_DIR).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { calcWOUsage } from '../src/utils/workOrder.js';
import { suggestGstRate } from '../src/utils/hsnRates.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SYS_DIR = path.resolve(__dirname, '..');

let passed = 0;
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};

// ---- Pure unit assertions: WO forecast margin & SAC 9985 ----
{
  const wo = {
    id: 'wo_test_1',
    woNumber: 'WO/2026-27/001',
    approvedBudget: 100000,
    items: [{ description: 'Painting', quantity: 1, rate: 100000 }],
  };
  const bills = [
    {
      id: 'b1', invoiceNumber: 'INV/1', invoiceType: 'tax-invoice', status: 'unpaid',
      workOrderId: 'wo_test_1', totalAmount: 50000,
      data: { totals: { taxableAmount: 42372.88, total: 50000 } },
    },
  ];
  const pos = [
    { id: 'po_1', poNumber: 'PO/1', workOrderId: 'wo_test_1', total: 40000, status: 'open' },
  ];
  const purchases = [
    // Linked to po_1 -> should NOT be double-counted in openPO!
    { id: 'pur_1', workOrderId: 'wo_test_1', poId: 'po_1', totalAmount: 15000, totalTax: 2288.14 },
  ];
  const expenses = [
    { id: 'exp_1', workOrderId: 'wo_test_1', amount: 5000, gstAmount: 0 },
  ];
  const u = calcWOUsage(wo, bills, pos, purchases, expenses);
  assert.equal(u.actualCost, 20000, 'actualCost = 15000 purchase + 5000 expense');
  assert.equal(u.openPO, 25000, 'openPO = 40000 PO - 15000 already billed against po_1');
  assert.equal(u.margin, 30000, 'actual margin = 50000 billed - 20000 actualCost');
  assert.equal(u.expectedRevenue, 100000, 'expectedRevenue = approvedBudget');
  assert.equal(u.forecastTotalCost, 45000, 'forecastTotalCost = 20000 actual + 25000 openPO');
  assert.equal(u.forecastMargin, 55000, 'forecastMargin = 100000 - 45000');
  assert.equal(u.projectedProfit, 55000, 'projectedProfit matches forecastMargin');
  assert.equal(u.costOverrun, false, '45000 <= 100000 budget');
  ok('WO separates actual margin, remaining openPO (no double-count), and forecast margin');

  const s9985 = suggestGstRate('9985');
  assert.ok(s9985 && /support services/i.test(s9985.label), `expected 9985 = Support services, got ${s9985?.label}`);
  const s998314 = suggestGstRate('998314');
  assert.ok(s998314 && /software|it/i.test(s998314.label), `expected 998314 = Software/IT, got ${s998314?.label}`);
  ok('SAC 9985 = Support services & 998314 = Software/IT (no duplicate overwrite)');
}

// ---- Live server integration tests: multi-company isolation & payroll period lock ----
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-mc-test-'));
const port = String(47900 + Math.floor(Math.random() * 500));
const base = `http://127.0.0.1:${port}`;

const server = spawn(process.execPath, ['server.js'], {
  cwd: SYS_DIR,
  env: { ...process.env, SD_DATA_DIR: tempDataDir, SD_PORT: port, SD_NO_BROWSER: '1' },
  stdio: 'pipe',
});

const api = async (url, method = 'GET', body = null, headers = {}) => {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body != null ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { json = null; }
  return { status: res.status, ok: res.ok, json };
};

try {
  // Wait for server boot
  let ready = false;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) { ready = true; break; }
    } catch { /* retrying */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.equal(ready, true, 'server booted for multi-company isolation test');

  const GA = '03AAAAA1111A1Z1';
  const GB = '29BBBBB2222B2Z2';
  const hdrA = { 'X-Company-Profile-Id': 'mc_alpha' };
  const hdrB = { 'X-Company-Profile-Id': 'mc_beta' };

  await api('/api/profile', 'POST', { id: 'mc_alpha', businessName: 'MC Alpha', gstin: GA });
  await api('/api/profiles', 'POST', { id: 'mc_alpha', businessName: 'MC Alpha', gstin: GA });
  await api('/api/profiles', 'POST', { id: 'mc_beta', businessName: 'MC Beta', gstin: GB });

  // 1) Create bills, expenses, cost centers under A and B via headers (without switching profile.json)
  await api('/api/bills', 'POST', {
    id: 'mc_bill_a', invoiceNumber: 'MCA/001', clientName: 'Client A', status: 'unpaid',
    invoiceDate: '2026-11-10',
    items: [{ id: 'i1', name: 'Svc A', hsn: '9985', quantity: 1, rate: 1000, taxPercent: 18 }],
    data: { profile: { gstin: GA, businessName: 'MC Alpha' }, details: {}, items: [{ id: 'i1', name: 'Svc A', hsn: '9985', quantity: 1, rate: 1000, taxPercent: 18 }], totals: { total: 1180 } },
  }, hdrA);
  await api('/api/bills', 'POST', {
    id: 'mc_bill_b', invoiceNumber: 'MCB/001', clientName: 'Client B', status: 'unpaid',
    invoiceDate: '2026-11-12',
    items: [{ id: 'i2', name: 'Svc B', hsn: '9985', quantity: 1, rate: 2000, taxPercent: 18 }],
    data: { profile: { gstin: GB, businessName: 'MC Beta' }, details: {}, items: [{ id: 'i2', name: 'Svc B', hsn: '9985', quantity: 1, rate: 2000, taxPercent: 18 }], totals: { total: 2360 } },
  }, hdrB);

  const billsA = (await api('/api/bills', 'GET', null, hdrA)).json.map((b) => b.invoiceNumber);
  const billsB = (await api('/api/bills', 'GET', null, hdrB)).json.map((b) => b.invoiceNumber);
  assert.deepEqual(billsA, ['MCA/001']);
  assert.deepEqual(billsB, ['MCB/001']);
  ok('Bills stay isolated between two GSTIN profiles via X-Company-Profile-Id');

  // 2) Expenses & Cost Centers preserve explicit company tags (never hijacked by profile.json)
  await api('/api/costcenters', 'POST', { id: 'cc_a', name: 'Alpha Site' }, hdrA);
  await api('/api/costcenters', 'POST', { id: 'cc_b', name: 'Beta Site' }, hdrB);
  assert.deepEqual((await api('/api/costcenters', 'GET', null, hdrA)).json.map((c) => c.id), ['cc_a']);
  assert.deepEqual((await api('/api/costcenters', 'GET', null, hdrB)).json.map((c) => c.id), ['cc_b']);

  await api('/api/expenses', 'POST', { id: 'exp_a', date: '2026-11-10', description: 'Alpha Exp', amount: 500, ownerGstin: GA, ownerName: 'MC Alpha' }, hdrA);
  await api('/api/expenses', 'POST', { id: 'exp_b', date: '2026-11-10', description: 'Beta Exp', amount: 900, ownerGstin: GB, ownerName: 'MC Beta' }, hdrA);
  assert.deepEqual((await api('/api/expenses', 'GET', null, hdrA)).json.map((e) => e.id), ['exp_a']);
  assert.deepEqual((await api('/api/expenses', 'GET', null, hdrB)).json.map((e) => e.id), ['exp_b']);
  ok('Cost Centers & Expenses respect headers and explicit ownerGstin tags without bleed');

  // 3) Switching profile.json + reading back keeps separation intact
  await api('/api/profile', 'POST', { id: 'mc_beta', businessName: 'MC Beta', gstin: GB });
  const billsAfterSwitch = (await api('/api/bills')).json.map((b) => b.invoiceNumber);
  assert.deepEqual(billsAfterSwitch, ['MCB/001']);
  ok('Switching active profile isolates default GET /api/bills cleanly');

  // 4) Export & re-import preserves both companies' records
  const exported = await api('/api/export');
  assert.equal(exported.ok, true);
  assert.equal((exported.json?.bills || []).length, 2, 'export includes both companies');
  const imp = await api('/api/import', 'POST', exported.json);
  assert.equal(imp.ok, true);
  assert.deepEqual((await api('/api/bills', 'GET', null, hdrA)).json.map((b) => b.invoiceNumber), ['MCA/001']);
  assert.deepEqual((await api('/api/bills', 'GET', null, hdrB)).json.map((b) => b.invoiceNumber), ['MCB/001']);
  ok('Multi-company backup export & import keeps records strictly separated');

  // 5) Payroll period-lock enforcement (process & lock blocked on locked month)
  const lockRes = await api('/api/period-lock', 'POST', { month: '2026-10', action: 'lock' });
  assert.equal(lockRes.ok, true, 'lock October 2026');
  const procLocked = await api('/api/hrm/payroll/process', 'POST', { month: 10, year: 2026 }, hdrA);
  assert.equal(procLocked.status, 403, `expected 403 period-locked on payroll process, got ${procLocked.status}`);
  assert.equal(procLocked.json?.code, 'period-locked', `expected period-locked code, got ${procLocked.json?.code}`);
  const lockLocked = await api('/api/hrm/payroll/lock', 'POST', { month: 10, year: 2026 }, hdrA);
  assert.equal(lockLocked.status, 403, `expected 403 period-locked on payroll lock, got ${lockLocked.status}`);
  assert.equal(lockLocked.json?.code, 'period-locked', `expected period-locked code, got ${lockLocked.json?.code}`);
  ok('HRM payroll process & lock respect locked accounting months (HTTP 403 period-locked)');

  console.log(`\n${passed} multi-company & re-audit regression assertions passed.`);
} finally {
  server.kill();
  await new Promise((r) => setTimeout(r, 400));
  try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
}
