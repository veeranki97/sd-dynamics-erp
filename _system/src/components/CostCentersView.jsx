import { suggestGstRate } from '../utils/hsnRates';
import {
  getHsnMaster, addHsnCode, removeHsnCode,
  getUnitMaster, addUnit as saveUnitMaster, removeUnit as deleteUnitMaster,
  getExpenseCategories, addExpenseCategory, removeExpenseCategory,
  loadMasterDataFromServer, syncMasterDataToServer,
  getHsnRate, setHsnRate,
} from '../utils/masterData';
import { useState, useEffect, lazy, Suspense } from 'react';
const InventoryViewLazy = lazy(() => import('./InventoryView'));
import { getAllCostCenters, saveCostCenter, deleteCostCenter } from '../store';
import { toast } from './Toast';
import { confirmAction, promptAction } from './ConfirmModal';
import ActionMenu from './ActionMenu';

/** Sequential cost-centre ids: CC-001, CC-002… (keeps existing ids unchanged). */
function nextCcId(list) {
  let max = 0;
  for (const c of list || []) {
    const m = String(c.id || '').match(/^(?:cc[_-]?|CC-?)(\d+)$/i);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  // Also count non-matching rows so new ids stay unique by sequence length
  const n = Math.max(max, (list || []).length);
  return `CC-${String(n + 1).padStart(3, '0')}`;
}

const TABS = [
  { id: 'cc', label: 'Cost Centres' },
  { id: 'hsn', label: 'HSN / SAC' },
  { id: 'units', label: 'Units' },
  { id: 'exp', label: 'Expense categories' },
  { id: 'services', label: 'Services' },
];

const tableWrap = { width: '100%', overflowX: 'auto' };
const tableFull = { width: '100%', tableLayout: 'fixed', borderCollapse: 'collapse' };

export default function CostCentersView() {
  const [hsnSearch, setHsnSearch] = useState('');
  const [unitSearch, setUnitSearch] = useState('');
  const [catSearch, setCatSearch] = useState('');
  const [tab, setTab] = useState(() => {
    try {
      const t = sessionStorage.getItem('sd_master_tab');
      if (t && ['cc', 'hsn', 'units', 'exp', 'services'].includes(t)) return t;
    } catch (_) {}
    return 'cc';
  });
  useEffect(() => {
    try { sessionStorage.setItem('sd_master_tab', tab); } catch (_) {}
  }, [tab]);

  const [list, setList] = useState([]);
  const [name, setName] = useState('');
  const [ccType, setCcType] = useState('site');
  const [ccSite, setCcSite] = useState('');
  const [parentId, setParentId] = useState('');
  const [editing, setEditing] = useState(null);
  const [newExpName, setNewExpName] = useState('');
  const [hsnList, setHsnList] = useState(() => getHsnMaster());
  const [unitList, setUnitList] = useState(() => getUnitMaster());
  const [expList, setExpList] = useState(() => getExpenseCategories());

  const CC_TYPES = [
    { id: 'site', label: 'Site / Plant', color: '#0369a1', bg: '#e0f2fe' },
    { id: 'activity', label: 'Activity / Service', color: '#047857', bg: '#d1fae5' },
    { id: 'project', label: 'Project / WO', color: '#6d28d9', bg: '#ede9fe' },
    { id: 'department', label: 'Department', color: '#b45309', bg: '#fef3c7' },
  ];
  const OM_EXPENSE_PRESETS = [
    'Painting', 'Testing & Commissioning', 'Module Cleaning', 'Grass Cutting',
    'Electrical & Cabling', 'Civil & Earthwork', 'Solar Spare Parts',
    'Manpower / Wages', 'Transport & Fuel', 'Tools & Consumables',
    'Safety & PPE', 'Site Food & Stay', 'Petty Cash / Misc',
  ];
  const OM_ACTIVITY_CC_PRESETS = [
    'Painting', 'Testing & Commissioning', 'Module Cleaning', 'Grass Cutting',
    'Preventive Maintenance', 'Breakdown / Repair',
  ];

  useEffect(() => {
    loadMasterDataFromServer().then(() => {
      try {
        setHsnList(getHsnMaster());
        setUnitList(getUnitMaster());
        setExpList(getExpenseCategories());
      } catch (e) { /* ignore */ }
    }).catch(() => {});
  }, []);

  const load = () => getAllCostCenters().then(setList).catch(() => toast('Failed to load cost centres', 'error'));
  useEffect(() => { load(); }, []);

  const addOrSave = async () => {
    if (!name.trim()) { toast('Name required', 'warning'); return; }
    const nm = name.trim().toLowerCase();
    if (list.some(c => (c.name || '').trim().toLowerCase() === nm && c.id !== editing?.id)) {
      toast(`Duplicate cost centre: "${name.trim()}" already exists`, 'error');
      return;
    }
    const id = editing?.id || nextCcId(list);
    await saveCostCenter({
      id,
      name: name.trim(),
      parentId: parentId || null,
      type: ccType || 'site',
      site: ccSite.trim(),
      active: true,
    });
    setName(''); setParentId(''); setCcSite(''); setEditing(null);
    load();
    toast(editing ? 'Cost Centre updated' : 'Cost Centre saved', 'success');
  };

  const startEdit = (c) => {
    setEditing(c);
    setName(c.name || '');
    setParentId(c.parentId || '');
    setCcType(c.type || 'site');
    setCcSite(c.site || '');
  };

  const loadOmActivityPresets = async () => {
    let added = 0;
    const existingLower = new Set((list || []).map(c => String(c.name || '').trim().toLowerCase()));
    let working = [...(list || [])];
    for (const preset of OM_ACTIVITY_CC_PRESETS) {
      if (existingLower.has(preset.toLowerCase())) continue;
      const id = nextCcId(working);
      const rec = { id, name: preset, parentId: parentId || null, type: 'activity', site: ccSite.trim(), active: true };
      await saveCostCenter(rec);
      working.push(rec);
      existingLower.add(preset.toLowerCase());
      added++;
    }
    load();
    toast(added > 0 ? `Added ${added} O&M activity cost centres` : 'All O&M activity presets already exist', added > 0 ? 'success' : 'info');
  };

  const addExpInline = () => {
    const t = newExpName.trim();
    if (!t) return;
    const res = addExpenseCategory(t);
    if (!res?.ok) { toast(res?.error || 'Duplicate category', 'error'); return; }
    setExpList(res.list);
    setNewExpName('');
    try { syncMasterDataToServer(); } catch (e) {}
    toast(`Category "${t}" saved`, 'success');
  };

  const loadOmExpensePresets = () => {
    let added = 0;
    let latest = expList;
    for (const p of OM_EXPENSE_PRESETS) {
      const res = addExpenseCategory(p);
      if (res?.ok) {
        latest = res.list;
        added++;
      }
    }
    setExpList(latest);
    try { syncMasterDataToServer(); } catch (e) {}
    toast(added > 0 ? `Added ${added} O&M / Solar expense categories` : 'All O&M presets already exist', added > 0 ? 'success' : 'info');
  };

  const copyCc = async (c) => {
    const id = nextCcId(list);
    const base = `${c.name || 'Cost centre'} (copy)`;
    let nm = base;
    let n = 2;
    while (list.some(x => (x.name || '').trim().toLowerCase() === nm.toLowerCase())) {
      nm = `${base} ${n++}`;
    }
    await saveCostCenter({ id, name: nm, parentId: c.parentId || null, active: true });
    load();
    toast(`Copied as ${nm}`, 'success');
  };

  const remove = async (id) => {
    const ok = await confirmAction({
      title: 'Delete cost centre?',
      message: 'This cannot be undone. Invoices already using it keep the old name.',
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await deleteCostCenter(id);
      load();
      toast('Deleted', 'success');
    } catch (e) {
      toast(e.message || 'Delete failed', 'error');
    }
  };

  const addHsn = async () => {
    const v = await promptAction({
      title: 'Add HSN / SAC',
      message: 'Enter 2, 4, 6 or 8 digit code',
      placeholder: 'e.g. 998599',
      confirmLabel: 'Next',
    });
    if (v == null) return;
    const code = String(v).trim();
    if (!/^\d{2}$|^\d{4}$|^\d{6}$|^\d{8}$/.test(code)) {
      toast('HSN/SAC must be 2, 4, 6 or 8 digits', 'error');
      return;
    }
    const suggested = (typeof suggestGstRate === 'function' ? suggestGstRate(code) : null);
    const defRate = suggested?.rate != null ? String(suggested.rate) : (getHsnRate(code) != null ? String(getHsnRate(code)) : '18');
    const rateStr = await promptAction({
      title: 'GST % for ' + code,
      message: 'Default GST rate for this HSN/SAC (0, 5, 12, 18, 28). Used as a suggestion on invoices.',
      placeholder: defRate,
      defaultValue: defRate,
      confirmLabel: 'Save',
    });
    if (rateStr == null) return;
    const rateNum = Number(String(rateStr).replace(/%/g, '').trim());
    if (!Number.isFinite(rateNum) || rateNum < 0 || rateNum > 28) {
      toast('Enter a valid GST % (0–28)', 'error');
      return;
    }
    const res = addHsnCode(code);
    if (!res?.ok) { toast(res?.error || 'Duplicate HSN', 'error'); return; }
    setHsnRate(code, rateNum);
    setHsnList(res.list);
    try { syncMasterDataToServer(); } catch (e) {}
    toast(`HSN/SAC ${code} @ ${rateNum}% saved`, 'success');
  };

  const editHsn = async (code) => {
    const v = await promptAction({
      title: 'Edit HSN / SAC',
      message: 'Enter 2, 4, 6 or 8 digit code',
      placeholder: code,
      defaultValue: code,
      confirmLabel: 'Next',
    });
    if (v == null) return;
    const nextCode = String(v).trim();
    if (!/^\d{2}$|^\d{4}$|^\d{6}$|^\d{8}$/.test(nextCode)) {
      toast('HSN/SAC must be 2, 4, 6 or 8 digits', 'error');
      return;
    }
    const curRate = getHsnRate(code);
    const suggested = (typeof suggestGstRate === 'function' ? suggestGstRate(nextCode) : null);
    const defRate = curRate != null ? String(curRate) : (suggested?.rate != null ? String(suggested.rate) : '18');
    const rateStr = await promptAction({
      title: 'GST % for ' + nextCode,
      message: 'Default GST rate (0–28). Leave as suggested or type a new %.',
      placeholder: defRate,
      defaultValue: defRate,
      confirmLabel: 'Save',
    });
    if (rateStr == null) return;
    const rateNum = Number(String(rateStr).replace(/%/g, '').trim());
    if (!Number.isFinite(rateNum) || rateNum < 0 || rateNum > 28) {
      toast('Enter a valid GST % (0–28)', 'error');
      return;
    }
    if (nextCode !== code) {
      removeHsnCode(code);
      const res = addHsnCode(nextCode);
      if (!res?.ok) {
        addHsnCode(code);
        toast(res?.error || 'Duplicate HSN', 'error');
        setHsnList(getHsnMaster());
        return;
      }
      setHsnList(res.list);
    }
    setHsnRate(nextCode, rateNum);
    try { syncMasterDataToServer(); } catch (e) {}
    toast(`HSN ${nextCode} @ ${rateNum}% saved`, 'success');
  };

  const copyHsn = async (code) => {
    await navigator.clipboard?.writeText?.(String(code)).catch(() => {});
    toast(`Copied ${code}`, 'success');
  };

  const removeHsn = async (code) => {
    const ok = await confirmAction({ title: 'Remove HSN/SAC?', message: code, confirmLabel: 'Remove', tone: 'danger' });
    if (!ok) return;
    setHsnList(removeHsnCode(code));
    try { syncMasterDataToServer(); } catch (e) {}
    toast('Removed', 'success');
  };

  const addUnit = async () => {
    const v = await promptAction({
      title: 'Add unit',
      message: 'e.g. Nos, Hrs, Sqft, Job',
      placeholder: 'Unit',
      confirmLabel: 'Save',
    });
    if (v == null) return;
    const t = String(v).trim();
    if (!t) return;
    const res = saveUnitMaster(t);
    if (!res?.ok) { toast(res?.error || 'Duplicate unit', 'error'); return; }
    setUnitList(res.list);
    try { syncMasterDataToServer(); } catch (e) {}
    toast(`Unit "${t}" saved`, 'success');
  };

  const editUnit = async (oldU) => {
    const v = await promptAction({
      title: 'Edit unit',
      message: `Current: ${oldU}`,
      placeholder: 'Unit',
      defaultValue: oldU,
      confirmLabel: 'Save',
    });
    if (v == null) return;
    const t = String(v).trim();
    if (!t) return;
    deleteUnitMaster(oldU);
    const res = saveUnitMaster(t);
    if (!res?.ok) {
      saveUnitMaster(oldU);
      toast(res?.error || 'Duplicate unit', 'error');
      setUnitList(getUnitMaster());
      return;
    }
    setUnitList(res.list);
    try { syncMasterDataToServer(); } catch (e) {}
    toast(`Unit updated to "${t}"`, 'success');
  };

  const copyUnit = async (u) => {
    const base = `${u} (copy)`;
    let nm = base;
    let n = 2;
    const lower = (unitList || []).map(x => String(x).toLowerCase());
    while (lower.includes(nm.toLowerCase())) nm = `${base} ${n++}`;
    const res = saveUnitMaster(nm);
    if (!res?.ok) { toast(res?.error || 'Could not copy', 'error'); return; }
    setUnitList(res.list);
    try { syncMasterDataToServer(); } catch (e) {}
    toast(`Copied as ${nm}`, 'success');
  };

  const removeUnit = async (u) => {
    const ok = await confirmAction({ title: 'Remove unit?', message: u, confirmLabel: 'Remove', tone: 'danger' });
    if (!ok) return;
    setUnitList(deleteUnitMaster(u));
    try { syncMasterDataToServer(); } catch (e) {}
    toast('Removed', 'success');
  };

  const addExp = async () => {
    const v = await promptAction({
      title: 'Add expense category',
      message: 'e.g. Direct Labor, Subcontract, Materials',
      placeholder: 'Category',
      confirmLabel: 'Save',
    });
    if (v == null) return;
    const t = String(v).trim();
    if (!t) return;
    const res = addExpenseCategory(t);
    if (!res?.ok) { toast(res?.error || 'Duplicate category', 'error'); return; }
    setExpList(res.list);
    try { syncMasterDataToServer(); } catch (e) {}
    toast(`Category "${t}" saved`, 'success');
  };

  const editExp = async (oldC) => {
    const v = await promptAction({
      title: 'Edit expense category',
      message: `Current: ${oldC}`,
      placeholder: 'Category',
      defaultValue: oldC,
      confirmLabel: 'Save',
    });
    if (v == null) return;
    const t = String(v).trim();
    if (!t) return;
    removeExpenseCategory(oldC);
    const res = addExpenseCategory(t);
    if (!res?.ok) {
      addExpenseCategory(oldC);
      toast(res?.error || 'Duplicate category', 'error');
      setExpList(getExpenseCategories());
      return;
    }
    setExpList(res.list);
    try { syncMasterDataToServer(); } catch (e) {}
    toast(`Category "${t}" updated`, 'success');
  };

  const copyExp = async (c) => {
    const base = `${c} (copy)`;
    let nm = base;
    let n = 2;
    const lower = (expList || []).map(x => String(x).toLowerCase());
    while (lower.includes(nm.toLowerCase())) nm = `${base} ${n++}`;
    const res = addExpenseCategory(nm);
    if (!res?.ok) { toast(res?.error || 'Could not copy', 'error'); return; }
    setExpList(res.list);
    try { syncMasterDataToServer(); } catch (e) {}
    toast(`Copied as ${nm}`, 'success');
  };

  const removeExp = async (c) => {
    const ok = await confirmAction({ title: 'Remove category?', message: c, confirmLabel: 'Remove', tone: 'danger' });
    if (!ok) return;
    setExpList(removeExpenseCategory(c));
    try { syncMasterDataToServer(); } catch (e) {}
    toast('Removed', 'success');
  };

  const filteredHsn = (hsnList || []).filter(code =>
    !hsnSearch || String(code).toLowerCase().includes(String(hsnSearch).toLowerCase())
  );
  const filteredUnits = (unitList || []).filter(u =>
    !unitSearch || String(u).toLowerCase().includes(String(unitSearch).toLowerCase())
  );
  const filteredExp = (expList || []).filter(c =>
    !catSearch || String(c).toLowerCase().includes(String(catSearch).toLowerCase())
  );

  return (
    <div className="page master-data-page" style={{ width: '100%', maxWidth: 'none', padding: '0 4px' }}>
      <h1 style={{ marginBottom: 12, fontSize: '1.35rem', fontWeight: 700 }}>Master data</h1>

      <div style={{
        display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 16,
        borderBottom: '1px solid var(--border, #e5e7eb)', paddingBottom: 0,
      }}>
        {TABS.map(t => (
          <button
            key={t.id}
            type="button"
            className={tab === t.id ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
            style={{
              borderRadius: '8px 8px 0 0',
              borderBottom: tab === t.id ? '2px solid var(--primary, #2563eb)' : '2px solid transparent',
              marginBottom: -1,
            }}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'cc' && (
        <>
          <div style={{
            fontSize: '0.78rem', lineHeight: 1.45, color: 'var(--text-muted)',
            background: 'var(--bg-secondary, #f8fafc)', border: '1px solid var(--border)',
            borderRadius: 10, padding: '0.55rem 0.85rem', marginBottom: 10,
          }}>
            <strong style={{ color: 'var(--text)' }}>Tally / Zoho best practice:</strong> Put <strong>Sites / Plants</strong> (or Projects/WOs) as Cost Centres, and put work types like <em>Painting, Testing, Module Cleaning, Grass Cutting</em> in <strong>Expense categories</strong> (or tag Type = <em>Activity / Service</em> below) so you never multiply 10 activities × 20 sites.
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12, alignItems: 'center' }}>
            <input
              className="form-input"
              style={{ flex: '1 1 200px', minWidth: 150 }}
              placeholder="e.g. Chirala Solar Plant or Painting"
              value={name}
              onChange={e => setName(e.target.value)}
            />
            <select className="form-input" style={{ flex: '0 1 155px' }} value={ccType} onChange={e => setCcType(e.target.value)} title="Cost centre type">
              {CC_TYPES.map(tp => <option key={tp.id} value={tp.id}>{tp.label}</option>)}
            </select>
            <input
              className="form-input"
              style={{ flex: '0 1 160px', minWidth: 120 }}
              placeholder="Site / location (opt.)"
              value={ccSite}
              onChange={e => setCcSite(e.target.value)}
            />
            <select className="form-input" style={{ flex: '0 1 180px' }} value={parentId} onChange={e => setParentId(e.target.value)}>
              <option value="">— No parent (root) —</option>
              {list.map(c => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
            <button type="button" className="btn btn-primary" onClick={addOrSave}>
              {editing ? 'Update' : 'Add'}
            </button>
            {editing && (
              <button type="button" className="btn btn-secondary" onClick={() => { setEditing(null); setName(''); setParentId(''); setCcSite(''); setCcType('site'); }}>
                Cancel
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={loadOmActivityPresets} title="Add Painting, Testing, Module Cleaning, Grass Cutting, Preventive Maintenance & Breakdown">
              + O&amp;M Presets
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              title="Rename random ids (cc_xxxx) to sequential CC-001, CC-002…"
              onClick={async () => {
                const random = (list || []).filter(c => !/^CC-\d+$/i.test(String(c.id || '')));
                if (!random.length) { toast('All cost centres already use CC-### ids', 'info'); return; }
                const ok = await confirmAction({
                  title: 'Normalize cost centre IDs?',
                  message: random.length + ' centre(s) have non-sequential ids (e.g. cc_mucl…). They will be renamed to CC-###. Names and parents stay the same. Existing documents keep the old id in history until re-saved.',
                  confirmLabel: 'Normalize',
                  tone: 'warning',
                });
                if (!ok) return;
                let max = 0;
                for (const c of list || []) {
                  const m = String(c.id || '').match(/^CC-(\d+)$/i);
                  if (m) max = Math.max(max, parseInt(m[1], 10));
                }
                for (const c of random) {
                  max += 1;
                  const newId = 'CC-' + String(max).padStart(3, '0');
                  try {
                    await saveCostCenter({ id: newId, name: c.name, parentId: c.parentId || null, active: c.active !== false });
                    try { await deleteCostCenter(c.id); } catch (_) {}
                  } catch (e) {
                    toast(e.message || 'Failed on ' + c.name, 'error');
                  }
                }
                load();
                toast('Cost centre IDs normalized to CC-###', 'success');
              }}
            >
              Normalize IDs
            </button>
          </div>
          <div className="table-responsive" style={tableWrap}>
            <table className="data-table" style={tableFull}>
              <thead>
                <tr>
                  <th style={{ width: '30%' }}>NAME</th>
                  <th style={{ width: '16%' }}>TYPE</th>
                  <th style={{ width: '16%' }}>SITE</th>
                  <th style={{ width: '18%' }}>PARENT</th>
                  <th style={{ width: '12%' }}>ID</th>
                  <th style={{ width: '8%' }} />
                </tr>
              </thead>
              <tbody>
                {list.map(c => {
                  const tp = CC_TYPES.find(t => t.id === (c.type || 'site')) || CC_TYPES[0];
                  return (
                  <tr key={c.id}>
                    <td><strong>{c.name}</strong></td>
                    <td>
                      <span style={{ fontSize: '0.7rem', fontWeight: 700, padding: '2px 8px', borderRadius: 999, color: tp.color, background: tp.bg, whiteSpace: 'nowrap' }}>
                        {tp.label}
                      </span>
                    </td>
                    <td style={{ color: c.site ? 'var(--text)' : 'var(--text-muted)' }}>{c.site || '—'}</td>
                    <td>{list.find(x => x.id === c.parentId)?.name || '—'}</td>
                    <td style={{ fontFamily: 'ui-monospace, monospace', fontSize: '0.8rem' }}>{c.id}</td>
                    <td style={{ textAlign: 'right' }}>
                      <ActionMenu
                        items={[
                          { label: 'Edit', onClick: () => startEdit(c) },
                          { label: 'Copy', onClick: () => copyCc(c) },
                          { label: 'Delete', onClick: () => remove(c.id), danger: true },
                        ]}
                      />
                    </td>
                  </tr>
                  );
                })}
                {!list.length && (
                  <tr><td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No cost centres yet</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'hsn' && (
        <>
          <div style={{
            display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center',
            marginBottom: 12, width: '100%',
          }}>
            <input
              className="form-input"
              style={{ flex: '1 1 200px', minWidth: 140 }}
              placeholder="Search HSN…"
              value={hsnSearch || ''}
              onChange={e => setHsnSearch(e.target.value)}
            />
            <button type="button" className="btn btn-primary btn-sm" style={{ flex: '0 0 auto' }} onClick={addHsn}>
              ＋ Add HSN / SAC
            </button>
          </div>
          <div className="table-responsive" style={tableWrap}>
            <table className="data-table" style={tableFull}>
              <thead>
                <tr>
                  <th style={{ width: '14%' }}>CODE</th>
                  <th style={{ width: '12%' }}>TYPE</th>
                  <th style={{ width: '48%' }}>DESCRIPTION</th>
                  <th style={{ width: '12%' }}>GST %</th>
                  <th style={{ width: '14%' }} />
                </tr>
              </thead>
              <tbody>
                {filteredHsn.map(code => {
                  const info = (() => {
                    const custom = getHsnRate(code);
                    let s = null;
                    try { s = suggestGstRate(code); } catch { /* */ }
                    const isService = /^99/.test(String(code));
                    return {
                      label: (s && s.label) || (isService ? 'Service (SAC)' : 'Goods (HSN)'),
                      rate: custom != null ? custom : (s && s.rate != null ? s.rate : null),
                      kind: isService ? 'service' : 'goods',
                    };
                  })();
                  return (
                    <tr key={code}>
                      <td style={{ fontFamily: 'ui-monospace, monospace' }}>{code}</td>
                      <td>{info.kind === 'service' || /^99/.test(String(code)) ? 'Service' : 'Goods'}</td>
                      <td>{info.label || '—'}</td>
                      <td>{info.rate != null ? `${info.rate}%` : '—'}</td>
                      <td style={{ textAlign: 'right' }}>
                        <ActionMenu
                          items={[
                            { label: 'Edit', onClick: () => editHsn(code) },
                            { label: 'Copy', onClick: () => copyHsn(code) },
                            { label: 'Delete', onClick: () => removeHsn(code), danger: true },
                          ]}
                        />
                      </td>
                    </tr>
                  );
                })}
                {!filteredHsn.length && (
                  <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No HSN/SAC codes yet</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'units' && (
        <>
          <div style={{
            display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center',
            marginBottom: 12, width: '100%',
          }}>
            <input
              className="form-input"
              style={{ flex: '1 1 200px', minWidth: 140 }}
              placeholder="Search units…"
              value={unitSearch || ''}
              onChange={e => setUnitSearch(e.target.value)}
            />
            <button type="button" className="btn btn-primary btn-sm" onClick={addUnit}>＋ Add unit</button>
          </div>
          <div className="table-responsive" style={tableWrap}>
            <table className="data-table" style={tableFull}>
              <thead>
                <tr>
                  <th style={{ width: '80%' }}>UNIT</th>
                  <th style={{ width: '20%' }} />
                </tr>
              </thead>
              <tbody>
                {filteredUnits.map(u => (
                  <tr key={u}>
                    <td>{u}</td>
                    <td style={{ textAlign: 'right' }}>
                      <ActionMenu
                        items={[
                          { label: 'Edit', onClick: () => editUnit(u) },
                          { label: 'Copy', onClick: () => copyUnit(u) },
                          { label: 'Delete', onClick: () => removeUnit(u), danger: true },
                        ]}
                      />
                    </td>
                  </tr>
                ))}
                {!filteredUnits.length && (
                  <tr><td colSpan={2} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No units yet</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'exp' && (
        <>
          <div style={{
            display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center',
            marginBottom: 10, width: '100%',
          }}>
            <input
              className="form-input"
              style={{ flex: '1 1 200px', minWidth: 160 }}
              placeholder="Quick add (e.g. Grass Cutting, Painting, Testing…)"
              value={newExpName}
              onChange={e => setNewExpName(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addExpInline(); } }}
            />
            <button type="button" className="btn btn-primary btn-sm" onClick={addExpInline}>＋ Add category</button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={loadOmExpensePresets} title="Load Painting, Testing, Module Cleaning, Grass Cutting, Electrical, Manpower & site categories">
              Load O&amp;M / Solar Presets
            </button>
            <input
              className="form-input"
              style={{ flex: '0 1 200px', minWidth: 140 }}
              placeholder="Search categories…"
              value={catSearch || ''}
              onChange={e => setCatSearch(e.target.value)}
            />
          </div>
          <div className="table-responsive" style={tableWrap}>
            <table className="data-table" style={tableFull}>
              <thead>
                <tr>
                  <th style={{ width: '80%' }}>CATEGORY</th>
                  <th style={{ width: '20%' }} />
                </tr>
              </thead>
              <tbody>
                {filteredExp.map(c => (
                  <tr key={c}>
                    <td>{c}</td>
                    <td style={{ textAlign: 'right' }}>
                      <ActionMenu
                        items={[
                          { label: 'Edit', onClick: () => editExp(c) },
                          { label: 'Copy', onClick: () => copyExp(c) },
                          { label: 'Delete', onClick: () => removeExp(c), danger: true },
                        ]}
                      />
                    </td>
                  </tr>
                ))}
                {!filteredExp.length && (
                  <tr><td colSpan={2} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No categories yet</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'services' && (
        <div className="master-services-tab" style={{ marginTop: 0, width: '100%' }}>
          <Suspense fallback={<div style={{ padding: 24, color: 'var(--text-muted)' }}>Loading services…</div>}>
            <InventoryViewLazy embedded />
          </Suspense>
        </div>
      )}
    </div>
  );
}
