import { useState, useEffect, useMemo } from 'react';
import { getAllBills, getAllReceipts, saveBill, saveReceipt, getProfile } from '../store';
import { formatCurrency, belongsToProfile } from '../utils';
import { isReceivableDocument } from '../utils/revenueFilter';
import { downloadCsv } from '../utils/exportData';
import { confirmAction } from './ConfirmModal';
import { toast } from './Toast';

function ageDaysFrom(dateStr) {
  const t = Date.parse(dateStr || '');
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, Math.floor((Date.now() - t) / 86400000));
}

/**
 * Advanced Payment Reconciliation:
 * - KPI Summary (Open AR, Unapplied Credit, Exact Auto-Matches, Overdue Count)
 * - Auto-Match scoring (Exact amount, Reference match, FIFO oldest-first)
 * - 1-click Auto-Match Exact with confirmation
 * - Search, Client & Status filter pills, CSV exports
 */
export default function PaymentReconView() {
  const [bills, setBills] = useState([]);
  const [receipts, setReceipts] = useState([]);
  const [client, setClient] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all'); // all | exact | partial | overdue | unmatched
  const [busy, setBusy] = useState(false);

  const load = () => {
    Promise.all([getAllBills(), getAllReceipts(), getProfile().catch(() => null)])
      .then(([b, r, prof]) => {
        setBills((b || []).filter((x) => belongsToProfile(x, prof)));
        setReceipts((r || []).filter((x) => belongsToProfile(x, prof)));
      })
      .catch(() => toast('Load failed', 'error'));
  };
  useEffect(() => { load(); }, []);

  const names = useMemo(
    () => [...new Set(bills.map((b) => b.clientName).filter(Boolean))].sort(),
    [bills],
  );
  const mine = useMemo(
    () => bills.filter((b) => !client || b.clientName === client),
    [bills, client],
  );

  const advances = useMemo(() => {
    const q = search.trim().toLowerCase();
    const fromBills = mine
      .filter((b) => (Number(b.paidAmount) || 0) > (Number(b.totalAmount) || 0) + 0.01)
      .map((b) => ({
        id: b.id,
        kind: 'overpay',
        clientName: b.clientName,
        label: b.invoiceNumber,
        ref: b.referenceNo || '',
        date: b.invoiceDate || '',
        credit: +((Number(b.paidAmount) || 0) - (Number(b.totalAmount) || 0)).toFixed(2),
        bill: b,
      }));
    const fromReceipts = (receipts || [])
      .filter((r) => !r.deleted && !r.isDeleted && String(r.status || '').toLowerCase() !== 'void')
      .filter((r) => (r.paymentType === 'advance' || !r.againstInvoice) && (!client || r.clientName === client))
      .filter((r) => !((Number(r.appliedAmount) || 0) >= (Number(r.amount) || 0) - 0.01))
      .map((r) => ({
        id: r.id,
        kind: 'advance',
        clientName: r.clientName,
        label: r.receiptNo || r.id,
        ref: r.referenceNo || r.utr || '',
        date: r.date || '',
        credit: +((Number(r.amount) || 0) - (Number(r.appliedAmount) || 0)).toFixed(2),
        receipt: r,
      }));
    return [...fromBills, ...fromReceipts]
      .filter((x) => x.credit > 0.01)
      .filter((x) => !q || `${x.label} ${x.clientName} ${x.ref}`.toLowerCase().includes(q));
  }, [mine, receipts, client, search]);

  const openBase = useMemo(() => mine
    .filter((b) => {
      if (!isReceivableDocument(b)) return false;
      const due = (Number(b.totalAmount) || 0) - (Number(b.paidAmount) || 0) - (Number(b.cnApplied) || 0);
      const st = String(b.status || '').toLowerCase();
      return due > 0.01 && (st === 'unpaid' || st === 'partial' || st === 'overdue' || st === '');
    })
    .map((b) => {
      const due = +Math.max(0, (Number(b.totalAmount) || 0) - (Number(b.paidAmount) || 0) - (Number(b.cnApplied) || 0)).toFixed(2);
      const dueDate = b.dueDate || b.data?.details?.dueDate || b.invoiceDate || '';
      const invDate = b.data?.details?.invoiceDate || b.invoiceDate || '';
      const ageDays = ageDaysFrom(dueDate);
      const isPartial = (Number(b.paidAmount) || 0) > 0.01;
      const isOverdue = !!dueDate && new Date(dueDate) < new Date(new Date().toDateString());
      return { ...b, _due: due, _invDate: invDate, _dueDate: dueDate, _ageDays: ageDays, _isPartial: isPartial, _isOverdue: isOverdue };
    })
    .sort((a, b) => String(a._invDate).localeCompare(String(b._invDate))), [mine]);

  // Compute match suggestions for each open invoice
  const exactPairs = useMemo(() => {
    const usedCredits = new Set();
    const usedBills = new Set();
    const pairs = [];
    for (const b of openBase) {
      if (usedBills.has(b.id)) continue;
      const hit = advances.find(
        (a) => !usedCredits.has(a.id)
          && a.clientName === b.clientName
          && Math.abs(a.credit - b._due) <= 1.0,
      );
      if (hit) {
        usedCredits.add(hit.id);
        usedBills.add(b.id);
        pairs.push({ creditRow: hit, bill: b, amount: Math.min(hit.credit, b._due), score: 100 });
      }
    }
    return pairs;
  }, [openBase, advances]);

  const exactBillIds = useMemo(() => new Set(exactPairs.map((p) => p.bill.id)), [exactPairs]);

  const open = useMemo(() => {
    const q = search.trim().toLowerCase();
    return openBase.filter((b) => {
      if (q && !`${b.invoiceNumber} ${b.clientName}`.toLowerCase().includes(q)) return false;
      if (statusFilter === 'exact') return exactBillIds.has(b.id);
      if (statusFilter === 'partial') return b._isPartial;
      if (statusFilter === 'overdue') return b._isOverdue;
      if (statusFilter === 'unmatched') return !advances.some((a) => a.clientName === b.clientName);
      return true;
    });
  }, [openBase, search, statusFilter, exactBillIds, advances]);

  const kpis = useMemo(() => ({
    openTotal: +openBase.reduce((s, b) => s + b._due, 0).toFixed(2),
    creditTotal: +advances.reduce((s, a) => s + a.credit, 0).toFixed(2),
    exactCount: exactPairs.length,
    overdueCount: openBase.filter((b) => b._isOverdue).length,
  }), [openBase, advances, exactPairs]);

  const applyCredit = async (creditRow, openBill, { silent = false } = {}) => {
    const due = Math.max(0, (Number(openBill.totalAmount) || 0) - (Number(openBill.paidAmount) || 0) - (Number(openBill.cnApplied) || 0));
    const use = Math.round(Math.min(creditRow.credit, due) * 100) / 100;
    if (use <= 0) return;
    if (!silent) setBusy(true);
    try {
      const entry = {
        id: 'adj_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        amount: use,
        date: new Date().toISOString().slice(0, 10),
        mode: 'adjustment',
        noBank: true,
        note: `Recon from ${creditRow.label}`,
        recordedAt: new Date().toISOString(),
      };
      const nextPayments = [...(openBill.payments || []), entry];
      const newPaid = Math.round(((Number(openBill.paidAmount) || 0) + use) * 100) / 100;
      const nextStatus = newPaid >= (Number(openBill.totalAmount) || 0) - 0.01 ? 'paid' : 'partial';
      await saveBill({ ...openBill, paidAmount: newPaid, status: nextStatus, payments: nextPayments }, { overwrite: true });

      if (creditRow.kind === 'overpay' && creditRow.bill) {
        const src = creditRow.bill;
        const srcPaid = Math.max(0, Math.round(((Number(src.paidAmount) || 0) - use) * 100) / 100);
        await saveBill(
          { ...src, paidAmount: srcPaid, status: srcPaid >= (Number(src.totalAmount) || 0) - 0.01 ? 'paid' : (srcPaid > 0.01 ? 'partial' : 'unpaid') },
          { overwrite: true },
        );
      } else if (creditRow.kind === 'advance' && creditRow.receipt) {
        const r = creditRow.receipt;
        const prevApplied = Number(r.appliedAmount) || 0;
        const nextApplied = Math.min(Number(r.amount) || 0, Math.round((prevApplied + use) * 100) / 100);
        await saveReceipt({ ...r, appliedAmount: nextApplied });
      }
      if (!silent) {
        toast(`Applied ${formatCurrency(use)} to ${openBill.invoiceNumber}`, 'success');
        load();
      }
    } catch (e) {
      if (!silent) toast(e.message || 'Apply failed', 'error');
      throw e;
    } finally {
      if (!silent) setBusy(false);
    }
  };

  const runAutoMatchExact = async () => {
    if (exactPairs.length === 0) return;
    const totalMatchAmt = exactPairs.reduce((s, p) => s + p.amount, 0);
    const ok = await confirmAction({
      title: `Auto-match ${exactPairs.length} exact pair(s)?`,
      message: `Allocates ${formatCurrency(totalMatchAmt)} of unapplied advances/overpayments onto matching open tax invoices of the same client (within ₹1 rounding).`,
      confirmLabel: 'Match all',
      tone: 'primary',
    });
    if (!ok) return;
    setBusy(true);
    try {
      for (const pair of exactPairs) {
        await applyCredit(pair.creditRow, pair.bill, { silent: true });
      }
      toast(`Auto-matched ${exactPairs.length} invoice(s) (${formatCurrency(totalMatchAmt)})`, 'success');
      load();
    } catch (e) {
      toast(e?.message || 'Auto-match interrupted', 'error');
      load();
    } finally {
      setBusy(false);
    }
  };

  const pill = (id, label, count, color = '#2563eb') => (
    <button
      key={id}
      type="button"
      onClick={() => setStatusFilter(id)}
      style={{
        padding: '5px 11px', borderRadius: 999, fontSize: 12, fontWeight: 600, cursor: 'pointer',
        border: statusFilter === id ? `1px solid ${color}` : '1px solid var(--border)',
        background: statusFilter === id ? `${color}18` : 'var(--card, #fff)',
        color: statusFilter === id ? color : 'var(--text)',
      }}
    >
      {label} ({count})
    </button>
  );

  return (
    <div className="page dashboard-container">
      <div className="page-header" style={{ marginBottom: 10 }}>
        <div>
          <h1 className="page-title" style={{ marginBottom: 2 }}>Payment Reconciliation</h1>
          <p className="page-subtitle" style={{ margin: 0 }}>
            Auto-match unapplied advances &amp; overpayments to open tax invoices (DC / QUO / PI excluded)
          </p>
        </div>
        {exactPairs.length > 0 && (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={runAutoMatchExact}>
            Auto-Match Exact ({exactPairs.length})
          </button>
        )}
      </div>

      {/* KPI Summary Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: 10, marginBottom: 12 }}>
        <div className="glass-panel" style={{ padding: '0.7rem 0.9rem' }}>
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)' }}>Open Receivables</div>
          <div style={{ fontSize: 20, fontWeight: 800, marginTop: 2 }}>{formatCurrency(kpis.openTotal)}</div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{openBase.length} open invoice(s)</div>
        </div>
        <div className="glass-panel" style={{ padding: '0.7rem 0.9rem' }}>
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)' }}>Unapplied Credit</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: '#059669', marginTop: 2 }}>{formatCurrency(kpis.creditTotal)}</div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{advances.length} credit item(s)</div>
        </div>
        <div className="glass-panel" style={{ padding: '0.7rem 0.9rem' }}>
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)' }}>Exact Auto-Matches</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: '#2563eb', marginTop: 2 }}>{kpis.exactCount}</div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Same client &amp; amount (±₹1)</div>
        </div>
        <div className="glass-panel" style={{ padding: '0.7rem 0.9rem' }}>
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)' }}>Overdue Invoices</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: kpis.overdueCount > 0 ? '#dc2626' : '#059669', marginTop: 2 }}>{kpis.overdueCount}</div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Past due date</div>
        </div>
      </div>

      {/* Filters & Export Bar */}
      <div className="glass-panel" style={{ padding: '0.65rem 0.85rem', marginBottom: 14, display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <input
          type="text"
          className="form-input"
          style={{ flex: '1 1 200px', minWidth: 160 }}
          placeholder="Search invoice, receipt, UTR, client…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select className="form-input" style={{ flex: '0 1 220px' }} value={client} onChange={(e) => setClient(e.target.value)}>
          <option value="">All clients</option>
          {names.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => {
          downloadCsv('Payment-Recon-Open-Invoices.csv', open, [
            { key: 'invoiceNumber', label: 'Invoice' },
            { key: 'clientName', label: 'Client' },
            { key: 'status', label: 'Status' },
            { key: 'totalAmount', label: 'Total' },
            { key: 'paidAmount', label: 'Paid' },
            { key: 'due', label: 'Due', get: (b) => b._due },
            { key: 'ageDays', label: 'Age Days', get: (b) => b._ageDays },
          ]);
        }}>Export Open CSV</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => {
          downloadCsv('Payment-Recon-Unapplied-Credit.csv', advances, [
            { key: 'label', label: 'Ref' },
            { key: 'clientName', label: 'Client' },
            { key: 'kind', label: 'Kind' },
            { key: 'ref', label: 'UTR / Ref' },
            { key: 'credit', label: 'Credit' },
          ]);
        }}>Export Credit CSV</button>
      </div>

      {/* Status Filter Pills */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 14 }}>
        {pill('all', 'All Open', openBase.length, '#2563eb')}
        {pill('exact', 'Exact Match Ready', exactPairs.length, '#059669')}
        {pill('partial', 'Partially Paid', openBase.filter((b) => b._isPartial).length, '#7c3aed')}
        {pill('overdue', 'Overdue', openBase.filter((b) => b._isOverdue).length, '#dc2626')}
        {pill('unmatched', 'No Credit Available', openBase.filter((b) => !advances.some((a) => a.clientName === b.clientName)).length, '#64748b')}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 16 }}>
        <div className="glass-panel p-4">
          <h3 style={{ marginTop: 0 }}>Unapplied Credit ({advances.length})</h3>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {advances.map((a) => (
              <li key={a.id} style={{ padding: '10px 0', borderBottom: '1px solid var(--border, #e2e8f0)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <strong>{a.label}</strong>
                  <strong style={{ color: '#059669' }}>{formatCurrency(a.credit)}</strong>
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                  {a.clientName} · <span style={{ textTransform: 'uppercase', fontSize: 10, fontWeight: 700 }}>{a.kind}</span>
                  {a.ref ? ` · Ref: ${a.ref}` : ''}
                  {a.date ? ` · ${a.date}` : ''}
                </div>
              </li>
            ))}
            {advances.length === 0 && <li style={{ color: 'var(--text-muted)', padding: '12px 0' }}>No unapplied advances or overpayments.</li>}
          </ul>
        </div>
        <div className="glass-panel p-4">
          <h3 style={{ marginTop: 0 }}>Open Invoices ({open.length})</h3>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {open.map((b) => {
              const matchingCredits = advances.filter((a) => a.clientName === b.clientName);
              const isExact = exactBillIds.has(b.id);
              return (
                <li key={b.id} style={{ padding: '10px 0', borderBottom: '1px solid var(--border, #e2e8f0)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <strong>{b.invoiceNumber}</strong>
                      {isExact && <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 999, color: '#047857', background: '#d1fae5' }}>100% Exact Match</span>}
                      {b._isOverdue && <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 999, color: '#b91c1c', background: '#fee2e2' }}>{b._ageDays}d overdue</span>}
                      {b._isPartial && <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 999, color: '#6d28d9', background: '#ede9fe' }}>Partial</span>}
                    </span>
                    <strong>{formatCurrency(b._due)}</strong>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                    {b.clientName} {b._invDate ? `· ${b._invDate}` : ''}
                  </div>
                  {matchingCredits.length > 0 && (
                    <div style={{ marginTop: 7, display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                      {matchingCredits.map((a) => {
                        const exactHit = Math.abs(a.credit - b._due) <= 1.0;
                        return (
                          <button
                            key={a.id}
                            type="button"
                            className={`btn btn-sm ${exactHit ? 'btn-primary' : 'btn-secondary'}`}
                            disabled={busy}
                            onClick={() => applyCredit(a, b)}
                          >
                            Apply {formatCurrency(Math.min(a.credit, b._due))} from {a.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </li>
              );
            })}
            {open.length === 0 && <li style={{ color: 'var(--text-muted)', padding: '12px 0' }}>No matching open invoices.</li>}
          </ul>
        </div>
      </div>
    </div>
  );
}
