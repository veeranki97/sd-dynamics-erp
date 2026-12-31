// Pure Check My Books hygiene evaluator (shared by SystemHealthView & unit tests).
// Never reports "allPassed: true" when any required collection failed to load.
import { effectiveGlJournals, toPaise } from './glPosting.js';

function profileScopeKey(rec) {
  if (!rec || typeof rec !== 'object') return '__default__';
  const gstin = String(rec.profileGstin || rec.ownerGstin || rec.data?.profile?.gstin || '').trim().toUpperCase().replace(/\s+/g, '');
  if (gstin) return 'gstin:' + gstin;
  const pid = String(rec.profileId || rec.data?.profile?.id || rec.data?.profile?.profileId || '').trim().toLowerCase();
  if (pid) return 'pid:' + pid;
  return '__default__';
}

export function evaluateBooksHealth({
  bills = [],
  receipts = [],
  journals = [],
  failures = [],
  checkedAt = '',
} = {}) {
  const safeFailures = Array.isArray(failures) ? failures.filter(Boolean) : [];
  const incomplete = safeFailures.length > 0;
  const billList = Array.isArray(bills) ? bills : [];
  const receiptList = Array.isArray(receipts) ? receipts : [];
  const journalList = Array.isArray(journals) ? journals : [];

  const activeJournals = effectiveGlJournals(journalList);

  const failedGlBills = billList.filter((b) =>
    b && !b.deleted && !b.isDeleted && String(b.glStatus || '').toLowerCase() === 'failed'
  );

  const unbalanced = [];
  for (const j of activeJournals) {
    let dr = 0;
    let cr = 0;
    for (const e of (j.entries || [])) {
      dr += toPaise(e.debit);
      cr += toPaise(e.credit);
    }
    if (dr !== cr) {
      unbalanced.push({
        id: j.id,
        date: j.date || '',
        ref: j.refLabel || j.invoiceNumber || j.receiptNumber || j.narration || j.id,
        diff: ((dr - cr) / 100).toFixed(2),
      });
    }
  }

  const reversedKeys = new Set();
  receiptList.forEach((r) => {
    if (!r || !(r.isReversed || String(r.status || '').toLowerCase() === 'reversed')) return;
    [r.id, r.receiptNumber, r.receiptNo].forEach((k) => {
      const s = String(k || '').trim();
      if (s) reversedKeys.add(s);
    });
  });

  const strayReversedCash = [];
  if (reversedKeys.size > 0) {
    for (const j of activeJournals) {
      const refs = [j.sourceId, j.refId, j.refLabel, j.receiptNumber, j.receiptNo]
        .map((x) => String(x || '').trim())
        .filter(Boolean);
      if (!refs.some((k) => reversedKeys.has(k))) continue;
      const hasCash = (j.entries || []).some((e) => {
        const code = String(e.accountCode || '').trim();
        const id = String(e.accountId || '').trim();
        const name = String(e.account || '').trim();
        return code === '1100' || code === '1210' || id === 'acc_1100' || id === 'acc_1210' || /^(1100|1210)\s*[—-]/i.test(name);
      });
      if (hasCash) {
        strayReversedCash.push({ id: j.id, date: j.date || '', ref: j.refLabel || j.receiptNumber || j.id });
      }
    }
  }

  // Scope duplicate invoice detection by business/GST profile so two distinct profiles
  // using the same sequence number (e.g., SD/2026-27/001) are never falsely flagged.
  const seenInv = new Map();
  const dupInvNums = [];
  for (const b of billList) {
    if (!b || b.deleted || b.isDeleted || /^(cancelled|canceled)$/i.test(String(b.status || ''))) continue;
    const num = String(b.invoiceNumber || '').trim().toLowerCase();
    if (!num) continue;
    const key = profileScopeKey(b) + '|' + num;
    if (seenInv.has(key)) {
      dupInvNums.push({ num: b.invoiceNumber, ids: [seenInv.get(key), b.id], scope: profileScopeKey(b) });
    } else {
      seenInv.set(key, b.id);
    }
  }

  const totalIssues = failedGlBills.length + unbalanced.length + strayReversedCash.length + dupInvNums.length;
  return {
    checkedAt: checkedAt || new Date().toLocaleTimeString('en-IN'),
    incomplete,
    failures: safeFailures,
    allPassed: !incomplete && totalIssues === 0,
    counts: {
      bills: billList.length,
      receipts: receiptList.length,
      activeJournals: activeJournals.length,
    },
    failedGlBills,
    unbalanced,
    strayReversedCash,
    dupInvNums,
    totalIssues,
  };
}
