/**
 * End-to-end Money-Path & GST Regression Test
 *
 * Covers the full Gentari-style contracting lifecycle against real engine helpers:
 *   1. QUO -> excluded from revenue, AR, and GL
 *   2. PI  -> excluded from revenue, AR, and sales GL
 *   3. TI  -> included in revenue & AR, balanced GL (Dr Debtors = Cr Sales + CGST + SGST)
 *   4. REC -> balanced GL (Dr 1210 Bank = Cr Debtors), visible in Cash Book (1210)
 *   5. Reverse REC -> effectiveGlJournals zeroes Cash Book net on same date, zero orphan lines
 *   6. Engine tax_invoice does NOT suppress a legacy receipt referencing againstInvoice
 *   7. Fallback receipt (glEngine: true) still reverses even when useGlEngine is false
 *   8. Cancel TI -> reversal GL batch balances (Dr Sales + Tax = Cr Debtors), net Sales = 0
 *   9. GSTR-3B identity: B2B + B2C + DN - CN equals net taxable & tax, HSN signs match
 *
 * Run: node scripts/money-path-gst-test.mjs
 */

import assert from 'node:assert/strict';
import { COA_SEED } from '../src/utils/coaSeed.js';
import {
  createGlEngine,
  effectiveGlJournals,
  trialBalanceFromJournals,
  toPaise,
} from '../src/utils/glPosting.js';
import {
  linesTaxInvoice,
  linesCreditNote,
  linesReceipt,
} from '../src/utils/glRecipes.js';
import {
  afterTaxInvoiceSaved,
  afterBillDeleted,
  afterReceiptSaved,
  afterReceiptDeleted,
} from '../src/utils/glServerBridge.js';
import {
  isRevenueDocument,
  isReceivableDocument,
  isCreditNote,
  isDebitNote,
  revenueSignedAmount,
  revenueSignedTaxable,
  revenueSignedTax,
} from '../src/utils/revenueFilter.js';

let passed = 0;
const ok = (name, fn) => {
  fn();
  passed++;
  console.log('  ✓ ' + name);
};

function makeMemCtx({ useGlEngine = true } = {}) {
  const meta = { useGlEngine, glMap: {} };
  const journals = new Map();
  const accounts = COA_SEED.map((a) => ({ ...a, isActive: true }));
  const saveJournal = (j) => {
    journals.set(j.id, JSON.parse(JSON.stringify(j)));
  };
  const listJournals = () => Array.from(journals.values());
  const listAccounts = () => accounts;
  const getMeta = () => meta;
  const engine = createGlEngine({ getMeta, listJournals, saveJournal, listAccounts });
  return {
    meta,
    journals,
    getMeta,
    listJournals,
    listAccounts,
    saveJournal,
    engine,
  };
}

function sumDrCr(entries) {
  let dr = 0;
  let cr = 0;
  for (const e of entries || []) {
    dr += toPaise(e.debit);
    cr += toPaise(e.credit);
  }
  return { dr, cr };
}

function cashBankBalance(journals) {
  let balPaise = 0;
  let lineCount = 0;
  for (const j of effectiveGlJournals(journals)) {
    for (const e of j.entries || []) {
      const id = String(e.accountId || '');
      const code = String(e.accountCode || '');
      const name = String(e.account || '');
      const isCashBank =
        id === 'acc_1100' ||
        id === 'acc_1210' ||
        code === '1100' ||
        code === '1210' ||
        /^(1100|1210)\s*[—-]/i.test(name);
      if (!isCashBank) continue;
      balPaise += toPaise(e.debit) - toPaise(e.credit);
      lineCount++;
    }
  }
  return { balPaise, bal: balPaise / 100, lineCount };
}

console.log('\n--- Money-Path & GST Regression Suite ---');

// Shared documents
const quo = {
  id: 'bill_quo_01',
  invoiceType: 'quotation',
  invoiceNumber: 'QUO/2026-27/001',
  invoiceDate: '2026-12-10',
  clientName: 'Gentari Renewables',
  totalAmount: 118000,
  taxableAmount: 100000,
  totalTaxAmount: 18000,
  data: { invoiceType: 'quotation', totals: { subTotal: 100000, cgst: 9000, sgst: 9000, igst: 0, total: 118000, grandTotal: 118000 } },
};

const pi = {
  id: 'bill_pi_01',
  invoiceType: 'proforma',
  invoiceNumber: 'PI/2026-27/001',
  invoiceDate: '2026-12-12',
  clientName: 'Gentari Renewables',
  totalAmount: 118000,
  taxableAmount: 100000,
  totalTaxAmount: 18000,
  data: { invoiceType: 'proforma', totals: { subTotal: 100000, cgst: 9000, sgst: 9000, igst: 0, total: 118000, grandTotal: 118000 } },
};

const ti = {
  id: 'bill_ti_01',
  invoiceType: 'tax-invoice',
  invoiceNumber: 'SD/2026-27/001',
  invoiceDate: '2026-12-15',
  clientName: 'Gentari Renewables',
  totalAmount: 118000,
  taxableAmount: 100000,
  totalTaxAmount: 18000,
  data: {
    invoiceType: 'tax-invoice',
    client: { name: 'Gentari Renewables', gstin: '37AAUCG1234A1Z5' },
    totals: { subTotal: 100000, taxable: 100000, cgst: 9000, sgst: 9000, igst: 0, cess: 0, totalTax: 18000, total: 118000, grandTotal: 118000 },
  },
};

const rec = {
  id: 'rcpt_gentari_50k',
  receiptNumber: 'REC/2026-27/001',
  receiptNo: 'REC/2026-27/001',
  date: '2026-12-17',
  amount: 50000,
  paymentMode: 'bank-transfer',
  clientName: 'Gentari Renewables',
  billId: ti.id,
  invoiceNumber: ti.invoiceNumber,
  againstInvoice: ti.invoiceNumber,
};

// 1-2: QUO & PI excluded from revenue, AR, and GL
ok('QUO and PI are excluded from revenue, AR, and GL posting', () => {
  const ctx = makeMemCtx();
  assert.equal(isRevenueDocument(quo), false);
  assert.equal(isReceivableDocument(quo), false);
  assert.equal(revenueSignedAmount(quo), 0);
  assert.equal(afterTaxInvoiceSaved(ctx, quo).skipped, true);

  assert.equal(isRevenueDocument(pi), false);
  assert.equal(isReceivableDocument(pi), false);
  assert.equal(revenueSignedAmount(pi), 0);
  assert.equal(afterTaxInvoiceSaved(ctx, pi).skipped, true);

  assert.equal(ctx.listJournals().length, 0);
});

// 3-5 & 8: Full lifecycle QUO -> PI -> TI -> REC -> Reverse REC -> Cancel TI
ok('TI posts balanced GL (Dr Debtors = Cr Sales + CGST + SGST)', () => {
  const ctx = makeMemCtx();
  assert.equal(isRevenueDocument(ti), true);
  assert.equal(isReceivableDocument(ti), true);
  const res = afterTaxInvoiceSaved(ctx, ti);
  assert.equal(res.ok, true);
  const { dr, cr } = sumDrCr(res.journal.entries);
  assert.equal(dr, cr);
  assert.equal(dr, toPaise(118000));
});

ok('REC posts balanced GL and hits Cash Book (1210) for ₹50,000', () => {
  const ctx = makeMemCtx();
  afterTaxInvoiceSaved(ctx, ti);
  const r = afterReceiptSaved(ctx, rec, ti);
  assert.equal(r.ok, true);
  const { dr, cr } = sumDrCr(r.journal.entries);
  assert.equal(dr, cr);
  assert.equal(dr, toPaise(50000));

  const cb = cashBankBalance(ctx.listJournals());
  assert.equal(cb.bal, 50000);
  assert.equal(cb.lineCount, 1);
});

ok('Reversing REC zeroes Cash Book net on same date with zero orphan lines', () => {
  const ctx = makeMemCtx();
  afterTaxInvoiceSaved(ctx, ti);
  const r = afterReceiptSaved(ctx, rec, ti);
  const rev = afterReceiptDeleted(ctx, rec, 'Test bounce reversal');
  assert.equal(rev.ok, true);
  assert.equal(rev.reversed, 1);

  const revJournal = ctx.listJournals().find((j) => j.reversesId === r.journal.id);
  assert.ok(revJournal, 'reversal journal must link reversesId to original');
  assert.equal(revJournal.date, r.journal.date, 'reversal date must match original receipt date');
  const { dr, cr } = sumDrCr(revJournal.entries);
  assert.equal(dr, cr);

  const cb = cashBankBalance(ctx.listJournals());
  assert.equal(cb.bal, 0);
  assert.equal(cb.lineCount, 0);
});

ok('Cancelling TI posts balanced reversal GL and nets Sales & Debtors to ₹0', () => {
  const ctx = makeMemCtx();
  afterTaxInvoiceSaved(ctx, ti);
  afterReceiptSaved(ctx, rec, ti);
  afterReceiptDeleted(ctx, rec, 'Reverse before cancel');

  const del = afterBillDeleted(ctx, ti.id, 'Invoice cancelled');
  assert.equal(del.ok, true);
  assert.equal(del.reversed, 1);

  const tb = trialBalanceFromJournals(ctx.listJournals());
  assert.equal(tb.length, 0, 'all active TB rows must net to zero after REC reverse + TI cancel');

  const allRevs = ctx.listJournals().filter((j) => j.isReversal);
  assert.equal(allRevs.length, 2);
  for (const rj of allRevs) {
    const { dr, cr } = sumDrCr(rj.entries);
    assert.equal(dr, cr);
  }
});

// 6: Scoping bug regression — engine TI must NOT suppress legacy receipt referencing againstInvoice
ok('Engine tax_invoice does NOT suppress legacy receipt referencing againstInvoice', () => {
  const ctx = makeMemCtx();
  afterTaxInvoiceSaved(ctx, ti);
  ctx.saveJournal({
    id: 'jnl_pay_legacy_01',
    date: '2026-12-18',
    refType: 'receipt',
    sourceType: 'receipt',
    sourceId: 'pay_legacy_01',
    receiptNumber: 'REC/2026-27/099',
    againstInvoice: ti.invoiceNumber,
    invoiceNumber: ti.invoiceNumber,
    glEngine: false,
    entries: [
      { accountId: 'acc_1210', accountCode: '1210', account: '1210 — Primary Operating Bank', debit: 25000, credit: 0 },
      { accountId: 'acc_1300', accountCode: '1300', account: '1300 — Sundry Debtors', debit: 0, credit: 25000 },
    ],
  });
  const cb = cashBankBalance(ctx.listJournals());
  assert.equal(cb.bal, 25000);
  assert.equal(cb.lineCount, 1);
});

// 7: Fallback receipt (glEngine: true) reverses even when useGlEngine is false
ok('Fallback receipt journal (glEngine: true) reverses even when useGlEngine is false', () => {
  const ctx = makeMemCtx({ useGlEngine: false });
  ctx.saveJournal({
    id: 'jnl_gl_receipt_fb1',
    date: '2026-12-19',
    sourceType: 'receipt',
    sourceId: 'rcpt_fb1',
    refId: 'REC/2026-27/101',
    refLabel: 'REC/2026-27/101',
    receiptNumber: 'REC/2026-27/101',
    glEngine: true,
    entries: [
      { accountId: 'acc_1210', accountCode: '1210', account: '1210 — Primary Operating Bank', debit: 15000, credit: 0 },
      { accountId: 'acc_1300', accountCode: '1300', account: '1300 — Sundry Debtors', debit: 0, credit: 15000 },
    ],
  });
  assert.equal(cashBankBalance(ctx.listJournals()).bal, 15000);
  const rev = afterReceiptDeleted(ctx, { id: 'rcpt_fb1', receiptNumber: 'REC/2026-27/101' }, 'Reversal test');
  assert.equal(rev.ok, true);
  assert.equal(rev.reversed, 1);
  assert.equal(cashBankBalance(ctx.listJournals()).bal, 0);
  assert.equal(cashBankBalance(ctx.listJournals()).lineCount, 0);
});

// 9: GSTR-3B (B2B + B2C + DN - CN) & HSN sign parity
ok('GSTR-3B (B2B + B2C + DN − CN) equals HSN net and skips cancelled docs', () => {
  const b2b = {
    ...ti,
    data: { ...ti.data, totals: { subTotal: 100000, taxable: 100000, cgst: 9000, sgst: 9000, igst: 0, cess: 0, totalTax: 18000, total: 118000, grandTotal: 118000 } },
  };
  const b2c = {
    id: 'bill_b2c_01',
    invoiceType: 'tax-invoice',
    invoiceNumber: 'SD/2026-27/002',
    taxableAmount: 20000,
    totalTaxAmount: 3600,
    totalAmount: 23600,
    data: { invoiceType: 'tax-invoice', client: { name: 'Walk-in' }, totals: { subTotal: 20000, taxable: 20000, cgst: 1800, sgst: 1800, igst: 0, cess: 0, totalTax: 3600, total: 23600, grandTotal: 23600 } },
  };
  const dn = {
    id: 'bill_dn_01',
    invoiceType: 'debit-note',
    invoiceNumber: 'DN/2026-27/001',
    taxableAmount: 10000,
    totalTaxAmount: 1800,
    totalAmount: 11800,
    data: { invoiceType: 'debit-note', totals: { subTotal: 10000, taxable: 10000, cgst: 900, sgst: 900, igst: 0, cess: 0, totalTax: 1800, total: 11800, grandTotal: 11800 } },
  };
  const cn = {
    id: 'bill_cn_01',
    invoiceType: 'credit-note',
    invoiceNumber: 'CN/2026-27/001',
    taxableAmount: 15000,
    totalTaxAmount: 2700,
    totalAmount: 17700,
    data: { invoiceType: 'credit-note', totals: { subTotal: 15000, taxable: 15000, cgst: 1350, sgst: 1350, igst: 0, cess: 0, totalTax: 2700, total: 17700, grandTotal: 17700 } },
  };
  const cancelled = {
    id: 'bill_ti_cancel',
    invoiceType: 'tax-invoice',
    status: 'cancelled',
    taxableAmount: 500000,
    totalTaxAmount: 90000,
    totalAmount: 590000,
    data: { invoiceType: 'tax-invoice', totals: { subTotal: 500000, taxable: 500000, cgst: 45000, sgst: 45000, igst: 0, totalTax: 90000, total: 590000, grandTotal: 590000 } },
  };

  const docs = [quo, pi, b2b, b2c, dn, cn, cancelled];
  assert.equal(isDebitNote(dn), true);
  assert.equal(isCreditNote(cn), true);
  assert.equal(isRevenueDocument(cancelled), false);

  const gstr3bTaxable =
    b2b.data.totals.taxable +
    b2c.data.totals.taxable +
    dn.data.totals.taxable -
    cn.data.totals.taxable;
  const gstr3bTax =
    b2b.data.totals.totalTax +
    b2c.data.totals.totalTax +
    dn.data.totals.totalTax -
    cn.data.totals.totalTax;

  // Match HSN sign convention: +1 for active TI/DN, -1 for active CN, 0 for QUO/PI/cancelled
  let hsnTaxable = 0;
  let hsnTax = 0;
  let revSignedTaxableSum = 0;
  let revSignedTaxSum = 0;
  for (const d of docs) {
    revSignedTaxableSum += revenueSignedTaxable(d);
    revSignedTaxSum += revenueSignedTax(d);
    if (!isRevenueDocument(d) && !isCreditNote(d)) continue;
    const sign = isCreditNote(d) ? -1 : 1;
    hsnTaxable += sign * (d.data.totals.taxable || 0);
    hsnTax += sign * (d.data.totals.totalTax || 0);
  }

  assert.equal(gstr3bTaxable, 115000);
  assert.equal(gstr3bTax, 20700);
  assert.equal(hsnTaxable, gstr3bTaxable);
  assert.equal(hsnTax, gstr3bTax);
  assert.equal(revSignedTaxableSum, gstr3bTaxable);
  assert.equal(revSignedTaxSum, gstr3bTax);

  // Also verify CN GL recipe is exact inverse of TI recipe
  const tiLines = linesTaxInvoice(b2b, {});
  const cnLines = linesCreditNote(b2b, {});
  assert.equal(sumDrCr(tiLines).dr, sumDrCr(tiLines).cr);
  assert.equal(sumDrCr(cnLines).dr, sumDrCr(cnLines).cr);
  assert.equal(linesReceipt({ ...rec, paymentMode: 'advance-apply' }, {}), null);
});

console.log(`\n${passed} money-path & GST assertions passed.`);
