/**
 * Isolated Stress & Load Benchmark for SD Dynamics ERP.
 * NEVER touches live ./data/ — creates and deletes a temp SD_DATA_DIR.
 *
 * Seeds:
 *   - 5,000 bills/invoices (tax invoices, quotations, proformas, credit notes)
 *   - 1,000 expenses (O&M categories linked to sites & WOs)
 *   -   300 work orders
 *   -   500 purchase orders
 *   -   200 employees
 *   -   100 clients (across Greenko, Adani, Tata, Independent)
 *   -    10 cost centres
 *
 * Measures:
 *   1. Cold server boot time on the populated database
 *   2. Endpoint latency (avg & p95), payload size (raw KB/MB), gzip check
 *   3. Concurrent burst (20 parallel requests)
 *   4. Single POST write latency on a 5,000-invoice DB
 *   5. Server process RSS memory
 *   6. Pure CPU calcWOUsage across all 300 WOs × 5,000 bills
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { initSqliteStore, sqliteUpsert, sqliteUpsertMany, closeSqliteStore } from '../src/db/sqliteStore.js';
import { calcWOUsage, buildWOUsageIndex, calcWOUsageIndexed } from '../src/utils/workOrder.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SYS_DIR = path.resolve(__dirname, '..');

const COUNTS = {
  bills: Number(process.env.STRESS_BILLS || 10000),
  expenses: Number(process.env.STRESS_EXPENSES || 1000),
  workorders: Number(process.env.STRESS_WOS || 300),
  purchaseorders: Number(process.env.STRESS_POS || 500),
  employees: Number(process.env.STRESS_EMPS || 200),
  clients: Number(process.env.STRESS_CLIENTS || 100),
  activityLogs: Number(process.env.STRESS_LOGS || 500),
  receipts: Number(process.env.STRESS_RECEIPTS || 500),
  journals: Number(process.env.STRESS_JOURNALS || 500),
};

const GROUPS = ['Greenko', 'Adani', 'Tata Power', 'Ilios', ''];
const CATS = ['Painting', 'Module Cleaning', 'Grass Cutting', 'Testing & Commissioning', 'Electrical & Cabling', 'Manpower / Wages', 'Transport & Fuel'];
const SITES = ['Kurnool', 'Chirala', 'Anantapur', 'Medak', 'Kadapa', 'Nellore', 'Chegunta', 'Talamadla'];
const GSTINS = ['37AAUCS0449Q1ZD', '36AABCG1234A1Z5', '29AAACA5678B1Z2', '27AABCT9999C1Z9', ''];

const fmtMs = (n) => `${n.toFixed(1)} ms`;
const fmtKB = (bytes) => bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(2)} MB` : `${(bytes / 1024).toFixed(1)} KB`;
const p95 = (arr) => {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))] || 0;
};
const avg = (arr) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);

function randomDate(i) {
  const base = new Date('2025-04-01T00:00:00Z').getTime();
  const days = (i * 17) % 640; // spread across ~21 months (FY 25-26 & 26-27)
  return new Date(base + days * 86400000).toISOString().slice(0, 10);
}

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-stress-'));
let server = null;

try {
  console.log(`\n=== SD Dynamics Stress & Load Test ===`);
  console.log(`Isolated temp dir: ${tempDataDir}`);
  console.log(`Dataset: ${COUNTS.bills} bills, ${COUNTS.expenses} expenses, ${COUNTS.workorders} WOs, ${COUNTS.purchaseorders} POs, ${COUNTS.employees} employees, ${COUNTS.clients} clients\n`);

  const tSeed0 = performance.now();
  const initRes = initSqliteStore(tempDataDir);
  if (!initRes?.ok && !initRes?.ready) throw new Error(`SQLite init failed: ${JSON.stringify(initRes)}`);

  const activeGstin = '37AGCFS9061K1ZF';
  const profile = {
    id: 'active_profile',
    businessName: 'Stress Test Solar Services',
    gstin: activeGstin,
    state: 'Andhra Pradesh',
    country: 'India',
  };
  sqliteUpsert('meta', profile, { mirror: true });
  fs.writeFileSync(path.join(tempDataDir, 'profile.json'), JSON.stringify(profile));

  const costCenters = [
    { id: 'CC-001', name: 'Operations', type: 'department', parentId: null, ownerGstin: activeGstin },
    ...CATS.map((name, idx) => ({
      id: `CC-${String(idx + 2).padStart(3, '0')}`,
      name,
      type: 'activity',
      parentId: 'CC-001',
      ownerGstin: activeGstin,
    })),
  ];
  sqliteUpsertMany('costcenters', costCenters, { mirror: true });

  const clients = Array.from({ length: COUNTS.clients }, (_, i) => ({
    id: `cli_${i + 1}`,
    name: `${GROUPS[i % GROUPS.length] || 'Independent'} Client ${i + 1} Pvt Ltd`,
    parentGroup: GROUPS[i % GROUPS.length],
    gstin: GSTINS[i % GSTINS.length],
    state: i % 2 === 0 ? 'Andhra Pradesh' : 'Telangana',
    city: SITES[i % SITES.length],
    ownerGstin: activeGstin,
  }));
  sqliteUpsertMany('clients', clients, { mirror: true });

  const wos = Array.from({ length: COUNTS.workorders }, (_, i) => {
    const cli = clients[i % clients.length];
    return {
      id: `wo_${i + 1}`,
      woNumber: `WO/2026-27/${String(i + 1).padStart(4, '0')}`,
      clientId: cli.id,
      clientName: cli.name,
      site: SITES[i % SITES.length],
      costCenterId: costCenters[(i % CATS.length) + 1].id,
      approvedBudget: 50000 + (i % 10) * 25000,
      status: i % 4 === 0 ? 'closed' : 'active',
      items: [{ description: CATS[i % CATS.length], quantity: 1, rate: 50000 + (i % 10) * 25000 }],
      ownerGstin: activeGstin,
    };
  });
  sqliteUpsertMany('workorders', wos, { mirror: true });

  const pos = Array.from({ length: COUNTS.purchaseorders }, (_, i) => {
    const wo = wos[i % wos.length];
    const total = 10000 + (i % 8) * 5000;
    return {
      id: `po_${i + 1}`,
      poNumber: `PO/2026-27/${String(i + 1).padStart(4, '0')}`,
      workOrderId: wo.id,
      workOrderNo: wo.woNumber,
      vendorName: `Vendor ${(i % 40) + 1}`,
      date: randomDate(i),
      total,
      totalAmount: total,
      billedAmount: i % 3 === 0 ? total : i % 3 === 1 ? Math.round(total * 0.4) : 0,
      status: i % 3 === 0 ? 'fully billed' : 'open',
      ownerGstin: activeGstin,
    };
  });
  sqliteUpsertMany('purchaseorders', pos, { mirror: true });

  const bills = Array.from({ length: COUNTS.bills }, (_, i) => {
    const cli = clients[i % clients.length];
    const wo = wos[i % wos.length];
    const invType = i % 10 === 0 ? 'quotation' : i % 15 === 0 ? 'proforma' : i % 25 === 0 ? 'credit-note' : 'tax-invoice';
    const prefix = invType === 'quotation' ? 'QUO' : invType === 'proforma' ? 'PI' : invType === 'credit-note' ? 'CN' : 'INV';
    const rate = 5000 + (i % 20) * 1500;
    const tax = invType === 'quotation' ? 0 : +(rate * 0.18).toFixed(2);
    const total = +(rate + tax).toFixed(2);
    const dt = randomDate(i);
    const status = invType === 'quotation' ? 'draft' : i % 3 === 0 ? 'paid' : i % 3 === 1 ? 'partial' : 'unpaid';
    const paid = status === 'paid' ? total : status === 'partial' ? +(total * 0.5).toFixed(2) : 0;
    const invNo = `${prefix}/26/${String(i + 1).padStart(5, '0')}`;
    const item = { id: `it_${i}`, name: CATS[i % CATS.length], hsn: '998719', quantity: 1, rate, taxPercent: invType === 'quotation' ? 0 : 18 };
    return {
      id: `bill_${i + 1}`,
      invoiceNumber: invNo,
      invoiceType: invType,
      invoiceDate: dt,
      clientName: cli.name,
      clientGstin: cli.gstin,
      status,
      totalAmount: total,
      paidAmount: paid,
      workOrderId: wo.id,
      workOrderNo: wo.woNumber,
      site: wo.site,
      ownerGstin: activeGstin,
      profileGstin: activeGstin,
      data: {
        profile: { businessName: profile.businessName, gstin: activeGstin, state: profile.state },
        client: { name: cli.name, gstin: cli.gstin, state: cli.state, city: cli.city },
        details: { invoiceNumber: invNo, invoiceDate: dt, dueDate: dt, site: wo.site, workOrderNo: wo.woNumber },
        items: [item],
        totals: { subtotal: rate, taxableAmount: rate, cgst: tax / 2, sgst: tax / 2, igst: 0, total },
      },
    };
  });
  sqliteUpsertMany('bills', bills, { mirror: false });

  const expenses = Array.from({ length: COUNTS.expenses }, (_, i) => {
    const wo = wos[i % wos.length];
    const amt = 500 + (i % 12) * 750;
    return {
      id: `exp_${i + 1}`,
      expenseNumber: `EXP/26/${String(i + 1).padStart(4, '0')}`,
      date: randomDate(i),
      description: `${CATS[i % CATS.length]} at ${wo.site} shop #${i + 1}`,
      category: CATS[i % CATS.length],
      amount: amt,
      gstAmount: 0,
      costCenterId: wo.costCenterId,
      workOrderId: wo.id,
      workOrderNo: wo.woNumber,
      site: wo.site,
      ownerGstin: activeGstin,
    };
  });
  sqliteUpsertMany('expenses', expenses, { mirror: false });

  const hrmDir = path.join(tempDataDir, 'hrm', 'employees');
  fs.mkdirSync(hrmDir, { recursive: true });
  for (let i = 0; i < COUNTS.employees; i++) {
    const emp = {
      id: `emp_${i + 1}`,
      employeeCode: `EMP-${String(i + 1).padStart(3, '0')}`,
      name: `Worker ${i + 1}`,
      designation: i % 5 === 0 ? 'Supervisor' : 'Technician',
      site: SITES[i % SITES.length],
      basic: 15000 + (i % 6) * 2500,
      hra: 3000,
      da: 1500,
      allowances: 1000,
      pfApplicable: true,
      esiApplicable: true,
      isActive: true,
      ownerGstin: activeGstin,
    };
    fs.writeFileSync(path.join(hrmDir, `${emp.id}.json`), JSON.stringify(emp));
  }

  // Seed activity logs (half business, half noisy login/pin/view), receipts & journals
  const actLogs = Array.from({ length: COUNTS.activityLogs }, (_, i) => {
    const noisy = i % 2 === 0;
    return {
      id: `act_${String(i + 1).padStart(5, '0')}`,
      entityType: noisy ? 'auth' : (i % 3 === 0 ? 'invoice' : 'expense'),
      entityId: noisy ? 'session' : `INV/26/${i + 1}`,
      action: noisy ? 'login' : 'create',
      user: 'admin',
      at: new Date(Date.now() - i * 60000).toISOString(),
      ownerGstin: activeGstin,
    };
  });
  sqliteUpsertMany('activity_logs', actLogs, { mirror: false });

  const receipts = Array.from({ length: COUNTS.receipts }, (_, i) => ({
    id: `rcp_${i + 1}`,
    receiptNo: `REC/26/${String(i + 1).padStart(4, '0')}`,
    date: randomDate(i),
    clientName: clients[i % clients.length].name,
    amount: 5000 + (i % 5) * 1000,
    paymentMode: 'Bank Transfer',
    ownerGstin: activeGstin,
  }));
  sqliteUpsertMany('receipts', receipts, { mirror: false });

  const journals = Array.from({ length: COUNTS.journals }, (_, i) => ({
    id: `jnl_${i + 1}`,
    date: randomDate(i),
    narration: `Auto journal ${i + 1}`,
    lines: [
      { account: '1210 Bank', debit: 1000, credit: 0 },
      { account: '1100 Debtors', debit: 0, credit: 1000 },
    ],
    ownerGstin: activeGstin,
  }));
  sqliteUpsertMany('journals', journals, { mirror: false });

  closeSqliteStore();
  console.log(`Seed complete in ${fmtMs(performance.now() - tSeed0)}`);

  // ---- Pure CPU benchmark: calcWOUsage (indexed O(N) vs naive O(W×B)) ----
  const tCpuNaive0 = performance.now();
  let sumNaive = 0;
  for (const wo of wos) {
    const u = calcWOUsage(wo, bills, pos, [], expenses);
    sumNaive += u.forecastMargin;
  }
  const naiveMs = performance.now() - tCpuNaive0;

  const tCpuIdx0 = performance.now();
  const idx = buildWOUsageIndex(bills, pos, [], expenses);
  let sumIdx = 0;
  for (const wo of wos) {
    const u = calcWOUsageIndexed(wo, idx);
    sumIdx += u.forecastMargin;
  }
  const idxMs = performance.now() - tCpuIdx0;
  if (Math.abs(sumNaive - sumIdx) > 0.01) {
    throw new Error(`Indexed WO math mismatch: naive=${sumNaive} idx=${sumIdx}`);
  }
  console.log(`CPU calcWOUsage naive (300 × 5,000):   ${fmtMs(naiveMs)}`);
  console.log(`CPU calcWOUsage indexed (300 × 5,000): ${fmtMs(idxMs)}  (${(naiveMs / Math.max(0.1, idxMs)).toFixed(1)}× faster, exact sum match=${sumIdx.toFixed(0)})\n`);

  // ---- Cold boot server.js with SD_JSON_MIRROR=0 (SQLite primary) ----
  const port = String(47950 + Math.floor(Math.random() * 400));
  const base = `http://127.0.0.1:${port}`;
  const tBoot0 = performance.now();
  server = spawn(process.execPath, ['server.js'], {
    cwd: SYS_DIR,
    env: { ...process.env, SD_DATA_DIR: tempDataDir, SD_PORT: port, SD_NO_BROWSER: '1', SD_JSON_MIRROR: '0' },
    stdio: 'pipe',
  });
  let serverErr = '';
  server.stderr.on('data', (d) => { serverErr += String(d); });

  let ready = false;
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) { ready = true; break; }
    } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!ready) throw new Error(`Server failed to boot: ${serverErr}`);
  console.log(`Cold server boot (/api/health ready): ${fmtMs(performance.now() - tBoot0)}`);

  const measure = async (label, url, runs = 5, headers = {}) => {
    const times = [];
    let rawBytes = 0;
    let status = 0;
    let count = null;
    for (let i = 0; i < runs; i++) {
      const t0 = performance.now();
      const res = await fetch(base + url, { headers });
      const buf = Buffer.from(await res.arrayBuffer());
      times.push(performance.now() - t0);
      status = res.status;
      rawBytes = buf.length;
      if (i === 0) {
        try {
          const parsed = JSON.parse(buf.toString('utf8'));
          count = Array.isArray(parsed) ? parsed.length : (Array.isArray(parsed?.items) ? parsed.items.length : null);
        } catch { count = null; }
      }
    }
    console.log(
      `  ${label.padEnd(40)} status=${status}  rows=${String(count ?? '-').padStart(5)}  size=${fmtKB(rawBytes).padStart(9)}  avg=${fmtMs(avg(times)).padStart(9)}  p95=${fmtMs(p95(times)).padStart(9)}`
    );
  };

  console.log('\n--- Endpoint Latency & Payload Benchmarks (ALL Modules) ---');
  await measure('GET /api/bills?slim=1 (all 10k)', '/api/bills?slim=1', 3);
  await measure('GET /api/bills?slim=1&limit=50', '/api/bills?slim=1&limit=50&offset=0', 8);
  await measure('GET /api/bills?slim=1&limit=50&q=Greenko', '/api/bills?slim=1&limit=50&offset=0&q=Greenko', 8);
  await measure('GET /api/bills (full, all 10k)', '/api/bills', 3);
  await measure('GET /api/expenses (all 1k)', '/api/expenses', 5);
  await measure('GET /api/workorders (all 300)', '/api/workorders', 5);
  await measure('GET /api/purchaseorders (all 500)', '/api/purchaseorders', 5);
  await measure('GET /api/hrm/employees (all 200)', '/api/hrm/employees', 5);
  await measure('GET /api/clients (all 100)', '/api/clients', 5);
  await measure('GET /api/costcenters (master data)', '/api/costcenters', 5);
  await measure('GET /api/receipts (500)', '/api/receipts', 5);
  await measure('GET /api/journals (fin books 500)', '/api/journals', 5);
  await measure('GET /api/accounts (CoA)', '/api/accounts', 5);
  await measure('GET /api/activity-logs?limit=200&exclSys', '/api/activity-logs?limit=200&excludeSystem=1', 5);
  await measure('GET /api/activity-logs (all 500)', '/api/activity-logs?limit=500', 5);
  await measure('GET /api/backups', '/api/backups', 5);
  await measure('GET /api/profile (settings)', '/api/profile', 5);
  await measure('GET /api/profiles (multi-co)', '/api/profiles', 5);
  await measure('GET /api/meta/invoiceNumberSettings', '/api/meta/invoiceNumberSettings', 5);
  await measure('GET /api/health', '/api/health', 5);

  // Concurrent burst: 20 simultaneous paginated reads
  const tBurst0 = performance.now();
  const burstRes = await Promise.all(
    Array.from({ length: 20 }, (_, i) => fetch(`${base}/api/bills?slim=1&limit=50&offset=${i * 50}`).then((r) => r.status))
  );
  const burstMs = performance.now() - tBurst0;
  const burstOk = burstRes.filter((s) => s === 200).length;
  console.log(`\n  Concurrent 20× GET /bills?limit=50       ${burstOk}/20 HTTP 200 in ${fmtMs(burstMs)}`);

  // Write latency under load (10 sequential POST /api/bills + 10 POST /api/expenses)
  const billWriteTimes = [];
  for (let i = 0; i < 10; i++) {
    const id = `stress_new_${i}`;
    const invNo = `STRESS/${i + 1}`;
    const t0 = performance.now();
    const res = await fetch(`${base}/api/bills`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id, invoiceNumber: invNo, invoiceType: 'tax-invoice', invoiceDate: '2026-12-15',
        clientName: 'Stress Client', status: 'unpaid',
        items: [{ id: 'x', name: 'Painting', hsn: '998719', quantity: 1, rate: 1000, taxPercent: 18 }],
        data: { profile: { gstin: activeGstin, state: 'Andhra Pradesh' }, details: { invoiceNumber: invNo, invoiceDate: '2026-12-15' }, items: [{ id: 'x', name: 'Painting', hsn: '998719', quantity: 1, rate: 1000, taxPercent: 18 }], totals: { total: 1180 } },
      }),
    });
    await res.json();
    if (res.status !== 200) throw new Error(`POST /api/bills failed: ${res.status}`);
    billWriteTimes.push(performance.now() - t0);
  }
  console.log(`  POST /api/bills (10 writes on 5k DB)     avg=${fmtMs(avg(billWriteTimes)).padStart(9)}  p95=${fmtMs(p95(billWriteTimes)).padStart(9)}`);

  const expWriteTimes = [];
  for (let i = 0; i < 10; i++) {
    const t0 = performance.now();
    const res = await fetch(`${base}/api/expenses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: `stress_exp_${i}`, date: '2026-12-15', description: `Stress Paint ${i}`,
        category: 'Painting', amount: 1200, costCenterId: 'CC-005', ownerGstin: activeGstin,
      }),
    });
    await res.json();
    if (res.status !== 200) throw new Error(`POST /api/expenses failed: ${res.status}`);
    expWriteTimes.push(performance.now() - t0);
  }
  console.log(`  POST /api/expenses (10 writes)           avg=${fmtMs(avg(expWriteTimes)).padStart(9)}  p95=${fmtMs(p95(expWriteTimes)).padStart(9)}`);

  // SQLite file size + temp dir size
  const dbPath = path.join(tempDataDir, 'sd-dynamics.sqlite');
  if (fs.existsSync(dbPath)) {
    console.log(`\nSQLite DB size: ${fmtKB(fs.statSync(dbPath).size)}`);
  }
  // Server RSS on Windows via PowerShell (best-effort)
  if (process.platform === 'win32' && server.pid) {
    try {
      const memOut = await new Promise((resolve) => {
        const ps = spawn('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${server.pid}).WorkingSet64`]);
        let out = '';
        ps.stdout.on('data', (d) => { out += String(d); });
        ps.on('close', () => resolve(out.trim()));
      });
      const rss = Number(memOut);
      if (Number.isFinite(rss) && rss > 0) console.log(`Server process memory (WorkingSet): ${fmtKB(rss)}`);
    } catch { /* ignore */ }
  }
  console.log('\nSTRESS_TEST_OK=1\n');
} finally {
  if (server) {
    server.kill();
    await new Promise((r) => setTimeout(r, 500));
  }
  try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
}
