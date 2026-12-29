/**
 * MSME 45-day payable ageing & Income Tax Section 43B(h) risk helper.
 * Pure functions — safe to run in browser and Node unit tests.
 */

export function calcPurchaseOutstanding(p) {
  if (!p || p.deleted || p.isDeleted) return 0;
  const tot = Number(p.totalAmount ?? p.totals?.finalTotal ?? p.total) || 0;
  const st = String(p.paymentStatus || p.status || '').toLowerCase();
  if (st === 'paid') return 0;
  if (st === 'partial') return Math.max(0, Math.round((tot - (Number(p.paidAmount) || 0)) * 100) / 100);
  return Math.max(0, Math.round(tot * 100) / 100);
}

/**
 * Compute ageing buckets and Section 43B(h) alerts across purchase bills.
 * @param {Array} purchases
 * @param {string|Date} asOfDate
 */
export function computeMsmeAgeing(purchases = [], asOfDate = new Date()) {
  const asOf = asOfDate instanceof Date ? asOfDate : new Date(String(asOfDate));
  const asOfMs = asOf.getTime();
  const buckets = { d0_15: 0, d16_30: 0, d31_45: 0, over45: 0 };
  const dueSoonBills = [];
  const overdue45Bills = [];

  for (const p of purchases) {
    const out = calcPurchaseOutstanding(p);
    if (out <= 0.01) continue;
    const rawDate = p.date || p.billDate || p.invoiceDate || '';
    const dMs = Date.parse(rawDate);
    if (!Number.isFinite(dMs)) continue;
    const ageDays = Math.max(0, Math.floor((asOfMs - dMs) / 86400000));
    if (ageDays <= 15) buckets.d0_15 += out;
    else if (ageDays <= 30) buckets.d16_30 += out;
    else if (ageDays <= 45) {
      buckets.d31_45 += out;
      dueSoonBills.push({ id: p.id, supplierName: p.supplierName || 'Vendor', invoiceNumber: p.invoiceNumber || p.purchaseNumber || p.id, ageDays, outstanding: out });
    } else {
      buckets.over45 += out;
      overdue45Bills.push({ id: p.id, supplierName: p.supplierName || 'Vendor', invoiceNumber: p.invoiceNumber || p.purchaseNumber || p.id, ageDays, outstanding: out });
    }
  }

  return {
    buckets: {
      d0_15: Math.round(buckets.d0_15 * 100) / 100,
      d16_30: Math.round(buckets.d16_30 * 100) / 100,
      d31_45: Math.round(buckets.d31_45 * 100) / 100,
      over45: Math.round(buckets.over45 * 100) / 100,
    },
    dueSoonCount: dueSoonBills.length,
    overdue45Count: overdue45Bills.length,
    dueSoonBills,
    overdue45Bills,
    totalOutstanding: Math.round((buckets.d0_15 + buckets.d16_30 + buckets.d31_45 + buckets.over45) * 100) / 100,
  };
}
