/**
 * MSME statutory payable ageing (MSMED Act Sec 15 & Income Tax Sec 43B(h)).
 * Pure functions — safe to run in browser and Node unit tests.
 *
 * Statutory rule:
 *   - Sec 43B(h) applies ONLY to registered Micro & Small enterprises (NOT Medium or non-MSME).
 *   - Without a written agreement: payment due within 15 days of acceptance/delivery.
 *   - With a written agreement: agreed period capped at max 45 days.
 */

export function calcPurchaseOutstanding(p) {
  if (!p || p.deleted || p.isDeleted || p.is_deleted) return 0;
  const st = String(p.paymentStatus || p.status || '').toLowerCase();
  if (st === 'paid' || st === 'cancelled' || st === 'canceled' || st === 'void') return 0;
  const tot = Number(p.totalAmount ?? p.totals?.finalTotal ?? p.total) || 0;
  if (st === 'partial') return Math.max(0, Math.round((tot - (Number(p.paidAmount) || 0)) * 100) / 100);
  return Math.max(0, Math.round(tot * 100) / 100);
}

/**
 * Returns true ONLY when the vendor/purchase is explicitly identified as a
 * registered Micro or Small enterprise under MSMED Act (excludes Medium & non-MSME).
 */
export function isMicroOrSmallMsme(p) {
  if (!p || typeof p !== 'object') return false;
  if (p.isMsmeMicroSmall === true) return true;
  if (p.isMsmeMicroSmall === false) return false;
  const tier = String(p.msmeType || p.vendorMsmeType || p.enterpriseType || p.msmeCategory || '').trim().toLowerCase();
  return tier === 'micro' || tier === 'small' || tier === 'micro enterprise' || tier === 'small enterprise';
}

/** Statutory credit period in days under MSMED Act Sec 15 (15d default, max 45d with agreement). */
export function msmeStatutoryDays(p) {
  if (p?.hasWrittenAgreement === true || Number(p?.agreedCreditDays) > 0) {
    const agreed = Number(p.agreedCreditDays) || 45;
    return Math.min(45, Math.max(15, Math.round(agreed)));
  }
  return 15;
}

/**
 * Compute ageing buckets (all payables) and statutory Section 43B(h) alerts
 * (strictly Micro & Small enterprises only).
 */
export function computeMsmeAgeing(purchases = [], asOfDate = new Date()) {
  const asOf = asOfDate instanceof Date ? asOfDate : new Date(String(asOfDate));
  const asOfMs = asOf.getTime();
  const buckets = { d0_15: 0, d16_30: 0, d31_45: 0, over45: 0 };
  const dueSoonBills = [];
  const overdue45Bills = [];
  const dueSoon43bh = [];
  const overdue43bh = [];
  let nonMsmeOutstanding = 0;

  for (const p of purchases) {
    const out = calcPurchaseOutstanding(p);
    if (out <= 0.01) continue;
    // Anchor to acceptance/delivery date when available per MSMED Act Sec 15
    const rawDate = p.acceptanceDate || p.deliveryDate || p.date || p.billDate || p.invoiceDate || '';
    const dMs = Date.parse(rawDate);
    if (!Number.isFinite(dMs)) continue;
    const ageDays = Math.max(0, Math.floor((asOfMs - dMs) / 86400000));
    const row = {
      id: p.id,
      supplierName: p.supplierName || p.vendorName || 'Vendor',
      invoiceNumber: p.invoiceNumber || p.purchaseNumber || p.id,
      ageDays,
      outstanding: out,
    };

    if (ageDays <= 15) buckets.d0_15 += out;
    else if (ageDays <= 30) buckets.d16_30 += out;
    else if (ageDays <= 45) {
      buckets.d31_45 += out;
      dueSoonBills.push(row);
    } else {
      buckets.over45 += out;
      overdue45Bills.push(row);
    }

    if (isMicroOrSmallMsme(p)) {
      const limitDays = msmeStatutoryDays(p);
      const secRow = { ...row, limitDays, daysOverdue: Math.max(0, ageDays - limitDays), hasWrittenAgreement: !!p.hasWrittenAgreement };
      if (ageDays > limitDays) overdue43bh.push(secRow);
      else if (ageDays >= Math.max(0, limitDays - 7)) dueSoon43bh.push(secRow);
    } else {
      nonMsmeOutstanding += out;
    }
  }

  const r2 = (n) => Math.round(n * 100) / 100;
  const atRiskAmount = r2(overdue43bh.reduce((s, x) => s + x.outstanding, 0));

  return {
    buckets: {
      d0_15: r2(buckets.d0_15),
      d16_30: r2(buckets.d16_30),
      d31_45: r2(buckets.d31_45),
      over45: r2(buckets.over45),
    },
    dueSoonCount: dueSoonBills.length,
    overdue45Count: overdue45Bills.length,
    dueSoonBills,
    overdue45Bills,
    totalOutstanding: r2(buckets.d0_15 + buckets.d16_30 + buckets.d31_45 + buckets.over45),
    sec43bh: {
      applicableCount: dueSoon43bh.length + overdue43bh.length,
      dueSoonCount: dueSoon43bh.length,
      overdueCount: overdue43bh.length,
      atRiskAmount,
      dueSoonBills: dueSoon43bh,
      overdueBills: overdue43bh,
      nonMsmeOutstanding: r2(nonMsmeOutstanding),
    },
  };
}
