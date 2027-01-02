import { useState, useEffect, useMemo, useCallback } from 'react';
import { toast } from './Toast';
import { confirmAction, promptAction } from './ConfirmModal';
import { INDIAN_STATES, numberToWords } from '../utils';
import { apiFetch, getProfile } from '../store';
import { getPrintSettings, drawUniversalDocHeader, drawUniversalSignatureBox, drawUniversalDocFooter } from '../utils/printSettings';

const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SKILL_CATS = ['Unskilled', 'Semi-skilled', 'Skilled', 'Highly Skilled'];
const GENDERS = ['Male', 'Female', 'Other'];

/** Mask sensitive IDs in lists (full value on employee edit form). */
function maskId(v, keep = 4) {
  const s = String(v || '').trim();
  if (!s) return '—';
  if (s.length <= keep) return '•'.repeat(s.length);
  return '•'.repeat(Math.max(0, s.length - keep)) + s.slice(-keep);
}

const emptyEmp = () => ({
  id: '',
  name: '',
  employeeCode: '',
  fatherName: '',
  dob: '',
  gender: '',
  doj: '',
  dol: '',
  department: '',
  designation: '',
  uan: '',
  esicNumber: '',
  aadhar: '',
  pan: '',
  bankName: '',
  accountNumber: '',
  ifsc: '',
  mobile: '',
  email: '',
  pfApplicable: true,
  esiApplicable: true,
  isActive: true,
  basic: 0, leaveCL: 12, leaveSL: 6, leaveEL: 15,
  hra: 0,
  da: 0,
  allowances: 0,
  state: '',
  site: '',
  siteId: '',
  skillCategory: 'Unskilled',
});

async function api(path, opts) {
  return apiFetch(`/api${path}`, opts);
}

async function downloadHrmReport(url, fallbackName) {
  let token = '';
  try { token = sessionStorage.getItem('sd_session_token') || ''; } catch (_) {}
  const headers = token ? { Authorization: 'Bearer ' + token, 'X-SD-Session': token } : {};
  const res = await fetch(url, { credentials: 'same-origin', headers });
  if (res.status === 401) {
    try {
      sessionStorage.removeItem('sd_app_unlocked');
      sessionStorage.removeItem('sd_session_token');
      window.dispatchEvent(new CustomEvent('sd-app-lock-required'));
    } catch (_) {}
    toast('Session locked — unlock PIN and retry download', 'warning');
    return;
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    toast(errText || 'Download failed', 'error');
    return;
  }
  const blob = await res.blob();
  const disp = res.headers.get('content-disposition') || '';
  const m = disp.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)["']?/i);
  const filename = (m && m[1]) || fallbackName || 'hrm-report';
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objUrl), 4000);
}

export default function HrmView() {
  const now = new Date();
  const [tab, setTab] = useState('dashboard');
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [year, setYear] = useState(now.getFullYear());
  const [employees, setEmployees] = useState([]);
  const [dash, setDash] = useState(null);
  const [config, setConfig] = useState({
    pfCap: 15000, esiCap: 21000, proration: 'ACTUAL', pfBase: 'BASIC_DA',
    sites: [], establishmentCode: '', esicCode: '', employerName: '',
    contractorNameAddress: '', natureLocationOfWork: '', contractEstablishmentNameAddress: '', principalEmployerNameAddress: '',
  });
  const [form, setForm] = useState(null);
  const [attRows, setAttRows] = useState([]);
  const [payroll, setPayroll] = useState(null);
  const [minWages, setMinWages] = useState([]);
  const [mwForm, setMwForm] = useState(null);
  const [siteDraft, setSiteDraft] = useState({ name: '', state: '' });
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [leaveRows, setLeaveRows] = useState([]);
  const [leaveForm, setLeaveForm] = useState(null);
  const [statSiteId, setStatSiteId] = useState('');
  const [siteEdit, setSiteEdit] = useState(null);
  const [attSearch, setAttSearch] = useState('');
  const [attSiteId, setAttSiteId] = useState('');
  const [arrearModal, setArrearModal] = useState(null);

  const applyMinWageFromMaster = useCallback((nextForm) => {
    const state = (nextForm.state || '').trim();
    const skill = (nextForm.skillCategory || 'Unskilled').trim();
    if (!state || !minWages?.length) return nextForm;
    const rows = minWages.filter((m) =>
      String(m.state || '').toLowerCase() === state.toLowerCase()
      && String(m.skillCategory || '').toLowerCase() === skill.toLowerCase()
    );
    if (!rows.length) {
      // try state-only match (any skill)
      const byState = minWages.filter((m) => String(m.state || '').toLowerCase() === state.toLowerCase());
      if (!byState.length) return nextForm;
      byState.sort((a, b) => String(b.effectiveFrom || '').localeCompare(String(a.effectiveFrom || '')));
      const pick = byState[0];
      const basicDay = Number(pick.basicPerDay) || 0;
      const daDay = Number(pick.daComponent) || 0;
      // monthly approx 26 days for basic suggestion
      const monthly = Math.round((basicDay + daDay) * 26);
      return {
        ...nextForm,
        basic: monthly || nextForm.basic,
        da: Math.round(daDay * 26) || nextForm.da,
        _minWageNote: `Suggested from min wages: ${pick.state} / ${pick.skillCategory} (₹${basicDay}/day basic)`,
      };
    }
    rows.sort((a, b) => String(b.effectiveFrom || '').localeCompare(String(a.effectiveFrom || '')));
    const pick = rows[0];
    const basicDay = Number(pick.basicPerDay) || 0;
    const daDay = Number(pick.daComponent) || 0;
    const monthly = Math.round((basicDay + daDay) * 26);
    return {
      ...nextForm,
      basic: monthly || nextForm.basic,
      da: Math.round(daDay * 26) || nextForm.da,
      _minWageNote: `From min wages: ${pick.state} · ${pick.skillCategory} · ₹${basicDay}/day /mo (from master) · was ₹${monthly}/mo`,
    };
  }, [minWages]);


  const daysInMonth = useMemo(() => new Date(year, month, 0).getDate(), [month, year]);
  const statUrl = useCallback((path) => {
    let u = `/api/hrm/reports/${path}?month=${month}&year=${year}`;
    if (statSiteId) u += `&siteId=${encodeURIComponent(statSiteId)}`;
    return u;
  }, [month, year, statSiteId]);

  const sitesForState = useMemo(() => {
    const sites = config.sites || [];
    if (!form?.state) return sites;
    return sites.filter((s) => !s.state || s.state === form.state);
  }, [config.sites, form?.state]);

  const loadEmployees = useCallback(async () => {
    try {
      setEmployees(await api('/hrm/employees'));
    } catch (e) {
      console.error(e); toast((e && e.message) || 'Failed to load employees — is server running?', 'error');
    }
  }, []);
  const loadDash = useCallback(async () => {
    try { setDash(await api(`/hrm/dashboard?month=${month}&year=${year}`)); } catch { /* ignore */ }
  }, [month, year]);
  const loadConfig = useCallback(async () => {
    try { setConfig(await api('/hrm/config')); } catch { /* ignore */ }
  }, []);
  const loadAtt = useCallback(async () => {
    try {
      const data = await api(`/hrm/attendance?month=${month}&year=${year}`);
      setAttRows(data.rows || []);
    } catch (e) { toast(e.message, 'error'); }
  }, [month, year]);
  const loadPayroll = useCallback(async () => {
    try { setPayroll(await api(`/hrm/payroll?month=${month}&year=${year}`)); } catch { setPayroll(null); }
  }, [month, year]);
  const loadMinWages = useCallback(async () => {
    try { setMinWages(await api('/hrm/minwages')); } catch { /* ignore */ }
  }, []);
  const loadLeave = useCallback(async () => {
    try { setLeaveRows(await api('/hrm/leave')); } catch { setLeaveRows([]); }
  }, []);

  useEffect(() => { loadEmployees(); loadConfig(); }, [loadEmployees, loadConfig]);
  useEffect(() => {
    if (tab === 'dashboard') loadDash();
    if (tab === 'attendance') loadAtt();
    if (tab === 'payroll' || tab === 'filings' || tab === 'registers' || tab === 'statutory') loadPayroll();
    if (tab === 'statutory' || tab === 'registers' || tab === 'attendance') loadAtt();
    if (tab === 'minwages') loadMinWages();
    if (tab === 'leave') loadLeave();
    if (tab === 'settings') { /* config already on mount */ }
    if (tab === 'employees') loadEmployees();
  }, [tab, month, year, loadDash, loadAtt, loadPayroll, loadMinWages, loadEmployees, loadLeave]);

  const saveEmp = async () => {
    if (!form?.name?.trim()) { toast('Employee name is required', 'warning'); return; }
    if (!form?.state?.trim()) { toast('State is required (Indian labour / min-wage rules)', 'warning'); return; }
    setBusy(true);
    const isEdit = !!(form.id && String(form.id).trim());
    try {
      const payload = {
        ...form,
        basic: Number(form.basic) || 0,
        hra: Number(form.hra) || 0,
        da: Number(form.da) || 0,
        allowances: Number(form.allowances) || 0,
        leaveCL: Number(form.leaveCL) || 0,
        leaveSL: Number(form.leaveSL) || 0,
        leaveEL: Number(form.leaveEL) || 0,
      };
      // Empty id → new employee
      if (!payload.id) delete payload.id;
      const saved = await api('/hrm/employees', { method: 'POST', body: JSON.stringify(payload) });
      toast(isEdit ? `Employee updated — ${saved.name || form.name}` : `Employee saved — ${saved.name || form.name}`, 'success');
      setForm(null);
      await loadEmployees();
      if (tab === 'dashboard') loadDash();
    } catch (e) {
      toast(e.message || 'Save failed', 'error');
    }
    setBusy(false);
  };

  const deleteEmp = async (emp) => {
    const ok = await confirmAction({
      title: 'Delete employee?',
      message: `${emp.name} (${emp.employeeCode || 'no code'}) will be marked inactive. Historical attendance & payroll stay for PF/ESI records.`,
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await api(`/hrm/employees/${encodeURIComponent(emp.id)}`, { method: 'DELETE' });
      toast(`Employee deleted — ${emp.name}`, 'success');
      if (form?.id === emp.id) setForm(null);
      await loadEmployees();
      loadDash();
    } catch (e) {
      toast(e.message || 'Delete failed', 'error');
    }
  };

  const buildAttGrid = () => {
    const map = {};
    attRows.forEach((r) => { map[r.empId] = r; });
    const rows = employees.filter((e) => e.isActive !== false).map((e) => {
      const existing = map[e.id];
      if (existing) return existing;
      const days = {};
      for (let d = 1; d <= daysInMonth; d++) days['D' + d] = '';
      return { empId: e.id, empName: e.name, employeeCode: e.employeeCode, days, payableDays: 0, otHours: 0 };
    });
    setAttRows(rows);
    if (!rows.length) toast('No active employees — add staff in Directory first', 'warning');
    else toast(`Attendance grid ready for ${rows.length} employee(s)`, 'info');
  };

  const setDay = (empId, dayKey, val) => {
    setAttRows((prev) => prev.map((r) => {
      if (r.empId !== empId) return r;
      const days = { ...r.days, [dayKey]: String(val || '').toUpperCase() };
      let p = 0;
      for (let d = 1; d <= daysInMonth; d++) {
        const v = days['D' + d] || '';
        if (v === 'P') p += 1;
        else if (v === 'W' || v === 'PL') p += 1;
        else if (v === 'H') p += 0.5;
      }
      return { ...r, days, payableDays: p };
    }));
  };

  const fillAll = (code) => {
    setAttRows((prev) => prev.map((r) => {
      const days = { ...r.days };
      for (let d = 1; d <= daysInMonth; d++) days['D' + d] = code;
      const p = code === 'P' || code === 'W' || code === 'PL' ? daysInMonth : code === 'H' ? daysInMonth * 0.5 : 0;
      return { ...r, days, payableDays: p };
    }));
  };

  const fillSundays = () => {
    setAttRows((prev) => prev.map((r) => {
      const days = { ...r.days };
      for (let d = 1; d <= daysInMonth; d++) {
        if (new Date(year, month - 1, d).getDay() === 0) days['D' + d] = 'W';
      }
      let p = 0;
      for (let d = 1; d <= daysInMonth; d++) {
        const v = days['D' + d] || '';
        if (v === 'P' || v === 'W' || v === 'PL') p += 1;
        else if (v === 'H') p += 0.5;
      }
      return { ...r, days, payableDays: p };
    }));
    toast('All Sundays marked as W (Week Off)', 'info');
  };

  const fillColumn = (dayNum) => {
    const k = 'D' + dayNum;
    setAttRows((prev) => {
      const first = String(prev[0]?.days?.[k] || '').toUpperCase();
      const nextCode = first === 'W' ? 'P' : 'W';
      return prev.map((r) => {
        const days = { ...r.days, [k]: nextCode };
        let p = 0;
        for (let d = 1; d <= daysInMonth; d++) {
          const v = days['D' + d] || '';
          if (v === 'P' || v === 'W' || v === 'PL') p += 1;
          else if (v === 'H') p += 0.5;
        }
        return { ...r, days, payableDays: p };
      });
    });
  };

  const cycleDay = (empId, dayKey, currentVal) => {
    const order = ['P', 'A', 'H', 'W', 'PL', ''];
    const idx = order.indexOf(String(currentVal || '').toUpperCase());
    setDay(empId, dayKey, order[(idx + 1) % order.length]);
  };

  const dayStyle = (val) => {
    const v = String(val || '').toUpperCase();
    if (v === 'P') return { bg: '#dcfce7', fg: '#166534', bd: '#86efac' };
    if (v === 'A') return { bg: '#fee2e2', fg: '#991b1b', bd: '#fca5a5' };
    if (v === 'H') return { bg: '#fef3c7', fg: '#92400e', bd: '#fcd34d' };
    if (v === 'W') return { bg: '#f1f5f9', fg: '#475569', bd: '#cbd5e1' };
    if (v === 'PL') return { bg: '#dbeafe', fg: '#1e40af', bd: '#93c5fd' };
    return { bg: 'var(--surface, #fff)', fg: 'var(--text, #0f172a)', bd: 'var(--border, #cbd5e1)' };
  };

  const downloadClraPdf = async (reg) => {
    try {
      const [{ jsPDF }, prof] = await Promise.all([
        import('jspdf'),
        getProfile().catch(() => ({})),
      ]);
      const ps = getPrintSettings();
      const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true });
      const pageW = 297;
      const mx = 8;
      const usableW = pageW - mx * 2; // 281mm
      const safe = (s) => String(s ?? '')
        .replace(/₹/g, 'Rs. ')
        .replace(/[\u2013\u2014\u2212]/g, '-')
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/[\u201c\u201d]/g, '"')
        .replace(/[^\x09\x0a\x0d\x20-\x7e]/g, ' ');
      const fmtInt = (n) => Math.round(Number(n) || 0).toLocaleString('en-IN');

      const selSite = statSiteId ? (config.sites || []).find((s) => s.id === statSiteId) : null;
      const hdr = {
        contractor: selSite?.contractorNameAddress || config.contractorNameAddress || prof?.businessName || '—',
        nature: selSite?.natureLocationOfWork || config.natureLocationOfWork || '—',
        estab: selSite?.contractEstablishmentNameAddress || config.contractEstablishmentNameAddress || '—',
        principal: selSite?.principalEmployerNameAddress || config.principalEmployerNameAddress || '—',
      };
      const monLabel = `${MONTH_NAMES[month - 1]}' ${year}`;
      const monTag = `${MONTH_NAMES[month - 1]}-${String(year).slice(-2)}`;
      const lastDay = new Date(year, month, 0).getDate();
      const periodLine = `Wage Period : ${MONTH_NAMES[month - 1]} ${year} (1/${String(month).padStart(2, '0')}/${year} to ${lastDay}/${String(month).padStart(2, '0')}/${year})`;
      const bizFor = `For ${safe(prof?.businessName || config.employerName || 'Contractor')}`;

      const FORM_META = {
        'form-t': { title: 'FORM - T', subtitle: 'COMBINED MUSTER ROLL CUM REGISTER OF ATTENDANCE', rule: '' },
        'form-xvii': { title: 'FORM - XVII  REGISTER OF WAGES', subtitle: '', rule: '[Vide Rule 78(1)(a)(i) of Contract Labour (Reg. & Abolition) Central & State Rules]' },
        'form-xiii': { title: 'FORM XIII', subtitle: 'Register of Workmen Employed by Contractor', rule: '[See Rule 75]' },
        'form-xx': { title: 'FORM - XX', subtitle: 'Register of Deductions for Damage or Loss', rule: '[See Rule 78 (2) (d)]' },
        'form-xxi': { title: 'FORM - XXI', subtitle: 'REGISTER OF FINES', rule: '[See Rule 78 (2) (d)]' },
        'form-xxii': { title: 'FORM XXII', subtitle: 'REGISTER OF ADVANCES', rule: '[See Rule 78 (2) (d)]' },
        'form-xxiii': { title: 'FORM XXIII', subtitle: 'REGISTER OF OVERTIME', rule: '[Rule 78(2)(e)]' },
      };
      const meta = FORM_META[reg.path] || { title: reg.title.toUpperCase(), subtitle: '', rule: '' };

      // Government statutory grey (#D9D9D9) boxed title & 2x2 header block matching uploaded PDFs
      const drawGreyBox = (x, y, w, h, fill = true) => {
        doc.setDrawColor(0, 0, 0);
        doc.setLineWidth(0.28);
        if (fill) { doc.setFillColor(217, 217, 217); doc.rect(x, y, w, h, 'FD'); }
        else doc.rect(x, y, w, h, 'S');
      };
      const drawCentered = (txt, cx, cy, size, bold = true, italic = false) => {
        doc.setFont('helvetica', bold ? (italic ? 'bolditalic' : 'bold') : 'normal');
        doc.setFontSize(size); doc.setTextColor(0, 0, 0);
        doc.text(safe(txt), cx, cy, { align: 'center' });
      };
      const drawWrappedCell = (txt, x, y, w, h, opts = {}) => {
        const { size = 6.2, bold = false, align = 'left', pad = 1.1, fill = false } = opts;
        if (fill) { doc.setFillColor(217, 217, 217); doc.rect(x, y, w, h, 'FD'); }
        else { doc.setDrawColor(0, 0, 0); doc.setLineWidth(0.22); doc.rect(x, y, w, h, 'S'); }
        doc.setFont('helvetica', bold ? 'bold' : 'normal');
        doc.setFontSize(size); doc.setTextColor(0, 0, 0);
        const lines = doc.splitTextToSize(safe(txt), Math.max(2, w - pad * 2));
        const lh = size * 0.42;
        const totalH = lines.length * lh;
        let ty = y + (h - totalH) / 2 + lh * 0.78;
        lines.forEach((ln) => {
          if (ty > y + h - 0.5) return;
          const tx = align === 'center' ? x + w / 2 : (align === 'right' ? x + w - pad : x + pad);
          doc.text(ln, tx, ty, { align });
          ty += lh;
        });
      };

      let y = 10;
      const drawGovHeader = () => {
        drawGreyBox(mx, y, usableW, 6.2); drawCentered(meta.title, mx + usableW / 2, y + 4.4, 10.5, true); y += 6.2;
        if (meta.subtitle) { drawGreyBox(mx, y, usableW, 5.4); drawCentered(meta.subtitle, mx + usableW / 2, y + 3.8, 8.8, true); y += 5.4; }
        if (meta.rule) { drawGreyBox(mx, y, usableW, 4.8); drawCentered(meta.rule, mx + usableW / 2, y + 3.5, 7.6, true, true); y += 4.8; }
        if (reg.path === 'form-xiii') {
          drawWrappedCell(`Nature and location of work: ${hdr.nature}`, mx, y, usableW, 5.5, { size: 6.8, fill: true }); y += 5.5;
          drawWrappedCell(`Name and address of establishment in/under contract is carried on : ${hdr.estab}`, mx, y, usableW, 5.5, { size: 6.8, fill: true }); y += 5.5;
          drawWrappedCell(`Name and address of principal employer : ${hdr.principal}`, mx, y, usableW, 5.5, { size: 6.8, fill: true }); y += 5.5;
        } else {
          const half = usableW / 2;
          drawWrappedCell(`Name and address of Contractor : ${hdr.contractor}`, mx, y, half, 9.2, { size: 6.6, bold: true, fill: true });
          drawWrappedCell(`Name and address of establishment in/under contract is carried on : ${hdr.estab}`, mx + half, y, half, 9.2, { size: 6.6, bold: true, fill: true });
          y += 9.2;
          drawWrappedCell(`Nature and location of work: ${hdr.nature}`, mx, y, half, 7.6, { size: 6.6, bold: true, fill: true });
          drawWrappedCell(`Name and address of principal employer : ${hdr.principal}`, mx + half, y, half, 7.6, { size: 6.6, bold: true, fill: true });
          y += 7.6;
          if (reg.path === 'form-xvii') {
            drawGreyBox(mx, y, usableW, 5.2);
            drawCentered(periodLine, mx + usableW / 2, y + 3.7, 7.4, true);
            y += 5.2;
          }
        }
      };
      drawGovHeader();

      const empFiltered = employees.filter((e) => !e.deleted && e.isActive !== false && (!selSite || e.siteId === selSite.id || e.site === selSite.name));
      const payRows = (payroll?.rows || []).filter((r) => !selSite || empFiltered.some((e) => e.id === r.empId));
      const attFiltered = attRows.filter((r) => !selSite || empFiltered.some((e) => e.id === r.empId));
      const empById = Object.fromEntries(employees.map((e) => [String(e.id), e]));

      const drawNumRow = (widths, nums) => {
        let cx = mx;
        widths.forEach((w, i) => { drawWrappedCell(nums[i] ?? '', cx, y, w, 4.4, { size: 6.2, bold: true, align: 'center', fill: true }); cx += w; });
        y += 4.4;
      };
      const drawDataRow = (widths, vals, h = 6.2, aligns = [], bold = false, size = 6.0) => {
        let cx = mx;
        widths.forEach((w, i) => { drawWrappedCell(vals[i] ?? '', cx, y, w, h, { size, bold, align: aligns[i] || 'center', pad: 0.9 }); cx += w; });
        y += h;
      };
      const drawNilBanner = (widths, rowSl, rowName, msg, startCol = 2, h = 6.2) => {
        let cx = mx;
        drawWrappedCell(rowSl, cx, y, widths[0], h, { size: 6.1, align: 'center' }); cx += widths[0];
        drawWrappedCell(rowName, cx, y, widths[1], h, { size: 6.1, align: 'left' }); cx += widths[1];
        const spanW = widths.slice(startCol).reduce((s, w) => s + w, 0);
        drawWrappedCell(msg, cx, y, spanW, h, { size: 6.6, bold: true, align: 'center' });
        y += h;
      };

      if (reg.path === 'form-t') {
        const fixedW = 9 + 46 + 8 + 14 + 12; // 89mm
        const dayW = (usableW - fixedW) / 31; // ~6.19mm each
        const ws = [9, 46, 8, ...Array(31).fill(dayW), 14, 12];
        let cx = mx;
        drawWrappedCell('Sl.\nNo.', cx, y, ws[0], 11.4, { size: 6.2, bold: true, align: 'center', fill: true }); cx += ws[0];
        drawWrappedCell('Name of the Employee', cx, y, ws[1], 11.4, { size: 6.6, bold: true, align: 'center', fill: true }); cx += ws[1];
        drawWrappedCell('M\n/\nF', cx, y, ws[2], 11.4, { size: 6.0, bold: true, align: 'center', fill: true }); cx += ws[2];
        const daysSpanW = dayW * 31;
        drawWrappedCell(monLabel, cx, y, daysSpanW, 5.8, { size: 7.4, bold: true, align: 'center', fill: true });
        for (let d = 1; d <= 31; d++) {
          drawWrappedCell(String(d), cx + (d - 1) * dayW, y + 5.8, dayW, 5.6, { size: 5.8, bold: true, align: 'center', fill: true });
        }
        cx += daysSpanW;
        drawWrappedCell('No. of\npayable\nDays', cx, y, ws[34], 11.4, { size: 5.6, bold: true, align: 'center', fill: true }); cx += ws[34];
        drawWrappedCell('Total\nOT\nHrs', cx, y, ws[35], 11.4, { size: 5.6, bold: true, align: 'center', fill: true });
        y += 11.4;
        cx = mx;
        drawWrappedCell('1', cx, y, ws[0], 4.4, { size: 6, bold: true, align: 'center', fill: true }); cx += ws[0];
        drawWrappedCell('2', cx, y, ws[1], 4.4, { size: 6, bold: true, align: 'center', fill: true }); cx += ws[1];
        drawWrappedCell('3', cx, y, ws[2], 4.4, { size: 6, bold: true, align: 'center', fill: true }); cx += ws[2];
        drawWrappedCell('4', cx, y, daysSpanW, 4.4, { size: 6, bold: true, align: 'center', fill: true }); cx += daysSpanW;
        drawWrappedCell('5', cx, y, ws[34], 4.4, { size: 6, bold: true, align: 'center', fill: true }); cx += ws[34];
        drawWrappedCell('6', cx, y, ws[35], 4.4, { size: 6, bold: true, align: 'center', fill: true });
        y += 4.4;
        empFiltered.forEach((e, idx) => {
          if (y + 6.4 > 166) { doc.addPage(); y = 10; drawGovHeader(); }
          const ar = attFiltered.find((a) => String(a.empId) === String(e.id));
          const g = String(e.gender || 'M').charAt(0).toUpperCase();
          const dayVals = Array.from({ length: 31 }, (_, i) => (i + 1 <= lastDay ? String(ar?.days?.['D' + (i + 1)] || '').toUpperCase() : ''));
          drawDataRow(ws, [idx + 1, e.name || '', g, ...dayVals, ar?.payableDays ?? 0, ar?.otHours ?? ''], 6.4, ['center', 'left', 'center', ...Array(31).fill('center'), 'center', 'center'], false, 5.8);
        });
        for (let k = empFiltered.length; k < 5; k++) drawDataRow(ws, [k + 1, ...Array(35).fill('')], 6.4);
      } else if (reg.path === 'form-xvii') {
        const ws = [8, 31, 13, 20, 17, 17, 11, 10, 11, 14, 14, 11, 11, 14, 12, 12, 13, 16, 26]; // sum = 281mm
        const h1 = 6.6, h2 = 11.4, th = h1 + h2;
        let cx = mx;
        const single = [
          ['Sl. No.', ws[0]], ['Name of\nWorkman', ws[1]], ['S.No in\nWorkman\nReg.', ws[2]],
          ['UAN', ws[3]], ['ESI', ws[4]], ['Designation /\nNature of\nwork done', ws[5]],
          ['No. of\nworking\ndays', ws[6]], ['Unit of\nWork\nDone', ws[7]], ['Daily Rate /\nPiece Rate', ws[8]],
        ];
        single.forEach(([t, w]) => { drawWrappedCell(t, cx, y, w, th, { size: 5.5, bold: true, align: 'center', fill: true }); cx += w; });
        const earnW = ws[9] + ws[10] + ws[11] + ws[12] + ws[13];
        drawWrappedCell('Amount of Wages earned', cx, y, earnW, h1, { size: 6.2, bold: true, align: 'center', fill: true });
        ['Basic\nWages', 'Dearness\nAllowance', 'Over\nTime', 'Others', 'Total'].forEach((t, i) => {
          drawWrappedCell(t, cx + ws.slice(9, 9 + i).reduce((a, b) => a + b, 0), y + h1, ws[9 + i], h2, { size: 5.4, bold: true, align: 'center', fill: true });
        });
        cx += earnW;
        const dedW = ws[14] + ws[15] + ws[16];
        drawWrappedCell('DEDUCTIONS', cx, y, dedW, h1, { size: 6.2, bold: true, align: 'center', fill: true });
        ['ESI\n0.75%', 'PF\n12%', 'Total\nDeduc-\ntions'].forEach((t, i) => {
          drawWrappedCell(t, cx + ws.slice(14, 14 + i).reduce((a, b) => a + b, 0), y + h1, ws[14 + i], h2, { size: 5.4, bold: true, align: 'center', fill: true });
        });
        cx += dedW;
        drawWrappedCell('Net Amount\nPaid', cx, y, ws[17], th, { size: 5.6, bold: true, align: 'center', fill: true }); cx += ws[17];
        drawWrappedCell('Employee\nSignature /\nThumb\nImpression', cx, y, ws[18], th, { size: 5.4, bold: true, align: 'center', fill: true });
        y += th;
        const rows = payRows.length ? payRows : empFiltered.map((e) => ({ empId: e.id, name: e.name, payableDays: 0, basicEarned: 0, daEarned: 0, otPay: 0, hraEarned: 0, allowancesEarned: 0, grossEarnings: 0, esiEE: 0, pfEE: 0, netSalary: 0 }));
        let tB = 0, tD = 0, tO = 0, tOt = 0, tG = 0, tE = 0, tP = 0, tN = 0;
        const aligns = ['center', 'left', 'center', 'center', 'center', 'center', 'center', 'center', 'right', 'right', 'right', 'right', 'right', 'right', 'right', 'right', 'right', 'right', 'center'];
        rows.forEach((r, idx) => {
          if (y + 6.4 > 166) { doc.addPage(); y = 10; drawGovHeader(); }
          const e = empById[String(r.empId)] || {};
          const basic = Number(r.basicEarned ?? r.basic ?? 0);
          const da = Number(r.daEarned ?? r.da ?? 0);
          const ot = Number(r.otPay ?? 0);
          const oth = Number(r.hraEarned ?? 0) + Number(r.allowancesEarned ?? 0);
          const gross = Number(r.grossEarnings ?? (basic + da + ot + oth));
          const esi = Number(r.esiEE ?? r.esiEmp ?? 0);
          const pf = Number(r.pfEE ?? r.pfEmp ?? 0);
          const net = Number(r.netSalary ?? Math.max(0, gross - esi - pf));
          const days = Number(r.payableDays ?? 0);
          const daily = Number(r.dailyRate ?? (Number(e.basic || 0) / 26)) || 0;
          tB += basic; tD += da; tOt += ot; tO += oth; tG += gross; tE += esi; tP += pf; tN += net;
          drawDataRow(ws, [
            idx + 1, r.name || e.name || '', '', e.uan || '', e.esicNumber || '', e.designation || '',
            days || '', '', daily ? Math.round(daily) : '',
            fmtInt(basic), fmtInt(da), ot ? fmtInt(ot) : '', oth ? fmtInt(oth) : '-', fmtInt(gross),
            fmtInt(esi), fmtInt(pf), fmtInt(esi + pf), fmtInt(net), '',
          ], 6.4, aligns, false, 5.4);
        });
        for (let k = rows.length; k < 5; k++) drawDataRow(ws, ['', ...Array(18).fill('')], 5.6);
        cx = mx;
        drawWrappedCell('Total', cx, y, ws.slice(0, 9).reduce((a, b) => a + b, 0), 6.2, { size: 6.4, bold: true, align: 'center', fill: true });
        cx += ws.slice(0, 9).reduce((a, b) => a + b, 0);
        [fmtInt(tB), fmtInt(tD), tOt ? fmtInt(tOt) : '', tO ? fmtInt(tO) : '-', fmtInt(tG), fmtInt(tE), fmtInt(tP), fmtInt(tE + tP), fmtInt(tN), ''].forEach((v, i) => {
          drawWrappedCell(v, cx, y, ws[9 + i], 6.2, { size: 5.8, bold: true, align: i < 9 ? 'right' : 'center', fill: true });
          cx += ws[9 + i];
        });
        y += 6.2;
      } else if (reg.path === 'form-xiii') {
        const ws = [9, 36, 12, 24, 22, 48, 22, 22, 24, 20, 22, 20]; // sum = 281mm
        const hs = [
          'Sl No.', 'Name and Surname of\nworkmen', 'Age &\nSex', "Father's /\nHusband's Name",
          'Nature of\nEmployment/\nDesignation', 'Permanent house address of\nworkman (Village and tehsil/\ntaluk and dist)',
          'Local Address', 'Date of\ncommencement\nof employment', 'Signature or\nthumb Impression\nof workman',
          'Date of\ntermination of\nemployment', 'Reason for\ntermination', 'Remarks',
        ];
        let cx = mx;
        ws.forEach((w, i) => { drawWrappedCell(hs[i], cx, y, w, 13.5, { size: 5.6, bold: true, align: 'center', fill: true }); cx += w; });
        y += 13.5;
        empFiltered.forEach((e, idx) => {
          if (y + 7 > 166) { doc.addPage(); y = 10; drawGovHeader(); }
          const sex = String(e.gender || '').charAt(0).toUpperCase();
          drawDataRow(ws, [
            idx + 1, e.name || '', sex, e.fatherName || '', e.designation || e.skillCategory || '',
            e.permanentAddress || e.address || e.site || '', e.localAddress || '', e.doj || '', '', e.dol || '', e.terminationReason || '', '',
          ], 7.0, ['center', 'left', 'center', 'left', 'center', 'left', 'left', 'center', 'center', 'center', 'center', 'center'], false, 5.7);
        });
        for (let k = empFiltered.length; k < 12; k++) drawDataRow(ws, [k + 1, ...Array(11).fill('')], 5.8);
      } else if (reg.path === 'form-xx') {
        const ws = [9, 34, 20, 20, 28, 17, 22, 28, 18, 17, 24, 24, 20]; // sum = 281mm
        const h1 = 10, h2 = 6.2;
        let cx = mx;
        ['Sl.\nNo.', 'Name of workman', "Father's/\nhusband's\nname", 'Designation/\nNature of\nemployment', 'Particulars of\ndamage or loss', 'Date of\ndamage or\nloss', 'Whether workman\nshowed cause\nagainst deduction', "Name of person in\nwhose presence\nemployee's explanation\nwas heard", 'Amount of\ndeduction\nimposed', 'No. of\ninstalments'].forEach((t, i) => {
          drawWrappedCell(t, cx, y, ws[i], h1 + h2, { size: 5.3, bold: true, align: 'center', fill: true }); cx += ws[i];
        });
        drawWrappedCell('Date of recovery', cx, y, ws[10] + ws[11], h1, { size: 5.6, bold: true, align: 'center', fill: true });
        drawWrappedCell('First\ninstalment', cx, y + h1, ws[10], h2, { size: 5.2, bold: true, align: 'center', fill: true });
        drawWrappedCell('Last\ninstalment', cx + ws[10], y + h1, ws[11], h2, { size: 5.2, bold: true, align: 'center', fill: true });
        cx += ws[10] + ws[11];
        drawWrappedCell('Remarks', cx, y, ws[12], h1 + h2, { size: 5.5, bold: true, align: 'center', fill: true });
        y += h1 + h2;
        drawNumRow(ws, Array.from({ length: 13 }, (_, i) => String(i + 1)));
        const msg = `Nil Deduction for Damages & loss for the Month of ${monTag}`;
        const mid = Math.max(0, Math.floor((Math.max(1, empFiltered.length) - 1) / 2));
        if (!empFiltered.length) drawNilBanner(ws, 1, '', msg, 2, 7.0);
        empFiltered.forEach((e, idx) => {
          if (idx === mid) drawNilBanner(ws, idx + 1, e.name || '', msg, 2, 6.2);
          else drawDataRow(ws, [idx + 1, e.name || '', ...Array(11).fill('')], 6.0, ['center', 'left']);
        });
        for (let k = Math.max(1, empFiltered.length); k < 12; k++) drawDataRow(ws, [k + 1, ...Array(12).fill('')], 5.6);
      } else if (reg.path === 'form-xxi') {
        const ws = [9, 36, 20, 22, 26, 17, 22, 30, 25, 22, 24, 28]; // sum = 281mm
        const hs = ['Sl.\nNo.', 'Name of workman', "Father's/\nHusband's\nname", 'Designation/\nNature of\nemployment', 'Act/Omission\nfor which fine\nimposed', 'Date of\noffence', 'Whether\nworkman showed\ncause against fine', "Name of person in\nwhose presence\nemployee's explanation\nwas heard", 'Wage periods\nand wages\npayable', 'Amount of\nfine\nimposed', 'Date on\nwhich fine\nrealised', 'Remarks'];
        let cx = mx;
        ws.forEach((w, i) => { drawWrappedCell(hs[i], cx, y, w, 15.5, { size: 5.4, bold: true, align: 'center', fill: true }); cx += w; });
        y += 15.5;
        drawNumRow(ws, Array.from({ length: 12 }, (_, i) => String(i + 1)));
        const msg = `No Fines For the Month of ${monTag}`;
        const mid = Math.max(0, Math.floor((Math.max(1, empFiltered.length) - 1) / 2));
        if (!empFiltered.length) drawNilBanner(ws, 1, '', msg, 2, 7.0);
        empFiltered.forEach((e, idx) => {
          if (idx === mid) drawNilBanner(ws, idx + 1, e.name || '', msg, 2, 6.2);
          else drawDataRow(ws, [idx + 1, e.name || '', ...Array(10).fill('')], 6.0, ['center', 'left']);
        });
        for (let k = Math.max(1, empFiltered.length); k < 12; k++) drawDataRow(ws, [k + 1, ...Array(11).fill('')], 5.6);
      } else if (reg.path === 'form-xxii') {
        const ws = [9, 36, 22, 24, 26, 28, 28, 26, 28, 26, 28]; // sum = 281mm
        const hs = ['Sl. No.', 'Name of workman', "Father's/\nHusband's name", 'Nature of\nemployment/\nDesignation', 'Wage period\nand wages\npayable', 'Date and amount of\nadvance given', 'Purpose(s) for\nwhich advance\nmade', 'No. of instalments\nby which advance\nto be repaid', 'Date and amount of\neach instalment\nrepaid', 'Date on which last\ninstalment was\nrepaid', 'Signature or thumb\nImpression of\nworkman'];
        let cx = mx;
        ws.forEach((w, i) => { drawWrappedCell(hs[i], cx, y, w, 15.5, { size: 5.5, bold: true, align: 'center', fill: true }); cx += w; });
        y += 15.5;
        drawNumRow(ws, Array.from({ length: 11 }, (_, i) => String(i + 1)));
        const msg = `No Advance for the Month of ${monTag}`;
        const mid = Math.max(0, Math.floor((Math.max(1, empFiltered.length) - 1) / 2));
        if (!empFiltered.length) drawNilBanner(ws, 1, '', msg, 2, 7.0);
        empFiltered.forEach((e, idx) => {
          if (idx === mid) drawNilBanner(ws, idx + 1, e.name || '', msg, 2, 6.2);
          else drawDataRow(ws, [idx + 1, e.name || '', ...Array(9).fill('')], 6.0, ['center', 'left']);
        });
        for (let k = Math.max(1, empFiltered.length); k < 12; k++) drawDataRow(ws, [k + 1, ...Array(10).fill('')], 5.6);
      } else {
        // FORM XXIII — Register of Overtime (12 columns)
        const ws = [9, 36, 22, 10, 24, 22, 26, 24, 24, 24, 28, 32]; // sum = 281mm
        const hs = ['Sl.\nNo.', 'Name of workman', "Father's/\nHusband's\nname", 'Sex', 'Designation/\nNature of\nemployment', 'Date on\nwhich overtime\nworked', 'Total overtime\nworked or production\nin case of piece rated', 'Normal rates\nof wages', 'Overtime\nrate of\nwages', 'Overtime\nearnings', 'Date on which\novertime wages\npaid', 'Remarks'];
        let cx = mx;
        ws.forEach((w, i) => { drawWrappedCell(hs[i], cx, y, w, 15.5, { size: 5.5, bold: true, align: 'center', fill: true }); cx += w; });
        y += 15.5;
        drawNumRow(ws, Array.from({ length: 12 }, (_, i) => String(i + 1)));
        const otRows = attFiltered.filter((a) => Number(a.otHours) > 0);
        if (!otRows.length) {
          const msg = `No Overtime for the Month of ${monTag}`;
          const mid = Math.max(0, Math.floor((Math.max(1, empFiltered.length) - 1) / 2));
          if (!empFiltered.length) drawNilBanner(ws, 1, '', msg, 2, 7.0);
          empFiltered.forEach((e, idx) => {
            if (idx === mid) drawNilBanner(ws, idx + 1, e.name || '', msg, 2, 6.2);
            else drawDataRow(ws, [idx + 1, e.name || '', ...Array(10).fill('')], 6.0, ['center', 'left']);
          });
          for (let k = Math.max(1, empFiltered.length); k < 12; k++) drawDataRow(ws, [k + 1, ...Array(11).fill('')], 5.6);
        } else {
          otRows.forEach((a, idx) => {
            const e = empById[String(a.empId)] || {};
            const daily = (Number(e.basic || 0) / 26) || 0;
            const hrRate = daily / 8;
            const otRate = hrRate * 1.5;
            const earn = Math.round(Number(a.otHours) * otRate * 100) / 100;
            drawDataRow(ws, [
              idx + 1, e.name || a.empName || '', e.fatherName || '', String(e.gender || 'M').charAt(0).toUpperCase(),
              e.designation || '', '', a.otHours, hrRate.toFixed(2), otRate.toFixed(2), earn.toFixed(2), '', '',
            ], 6.4, ['center', 'left', 'left', 'center', 'center', 'center', 'center', 'right', 'right', 'right', 'center', 'center'], false, 5.7);
          });
          for (let k = otRows.length; k < 12; k++) drawDataRow(ws, [k + 1, ...Array(11).fill('')], 5.6);
        }
      }

      // Signature + Round Seal block bottom-right (matching "For Sai Durga" + seal)
      const sigTopY = Math.max(y + 6, 148);
      if (sigTopY + 34 > 202) doc.addPage();
      drawUniversalSignatureBox(doc, {
        profile: prof,
        ps,
        rightX: pageW - mx,
        topY: sigTopY > 164 ? 18 : sigTopY,
        docTitle: bizFor,
        docNumber: `${MONTH_NAMES[month - 1]}-${year}${selSite ? '-' + selSite.name : ''}`,
        showStamp: true,
        stampLeftMinX: pageW / 2,
      });

      drawUniversalDocFooter(doc, { label: meta.title, pageW, marginX: mx, showJurisdiction: false });
      doc.save(`${reg.path}-${year}-${String(month).padStart(2, '0')}${selSite ? '-' + selSite.name.replace(/[^a-zA-Z0-9_-]/g, '_') : ''}.pdf`);
      toast(`Downloaded ${reg.title} PDF`, 'success');
    } catch (e) {
      console.error(e);
      toast(e?.message || 'PDF generation failed', 'error');
    }
  };

  const saveAtt = async () => {
    if (!attRows.length) { toast('Load grid first', 'warning'); return; }
    setBusy(true);
    try {
      await api('/hrm/attendance', { method: 'POST', body: JSON.stringify({ month, year, rows: attRows }) });
      toast(`Attendance saved — ${MONTH_NAMES[month - 1]} ${year}`, 'success');
    } catch (e) { toast(e.message, 'error'); }
    setBusy(false);
  };

  const processPayroll = async () => {
    setBusy(true);
    try {
      const data = await api('/hrm/payroll/process', { method: 'POST', body: JSON.stringify({ month, year }) });
      setPayroll(data);
      if (data.warnings?.length) toast(data.warnings.slice(0, 3).join('; '), 'warning');
      else toast(`Payroll processed — ${data.rows?.length || 0} employee(s)`, 'success');
      loadDash();
    } catch (e) { toast(e.message, 'error'); }
    setBusy(false);
  };

  const lockPayroll = async () => {
    const ok = await confirmAction({
      title: 'Lock payroll month?',
      message: `${MONTH_NAMES[month - 1]} ${year} will become read-only and post a balanced Salary Accrual journal in Financial Books. You can unlock it anytime later.`,
      confirmLabel: 'Lock month',
      tone: 'warning',
    });
    if (!ok) return;
    try {
      const data = await api('/hrm/payroll/lock', { method: 'POST', body: JSON.stringify({ month, year }) });
      setPayroll(data);
      toast('Payroll locked & GL journal posted', 'success');
    } catch (e) { toast(e.message, 'error'); }
  };

  const unlockPayroll = async () => {
    const ok = await confirmAction({
      title: 'Unlock payroll month?',
      message: `${MONTH_NAMES[month - 1]} ${year} will become editable again so you can update attendance, modify wages, and re-process. Any auto-posted payroll GL journal for this month will be removed until you re-lock.`,
      confirmLabel: 'Unlock month',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      const data = await api('/hrm/payroll/unlock', { method: 'POST', body: JSON.stringify({ month, year }) });
      setPayroll(data);
      toast('Payroll unlocked — you can now edit & re-process', 'success');
    } catch (e) { toast(e.message, 'error'); }
  };

  const saveConfig = async () => {
    try {
      const next = await api('/hrm/config', { method: 'POST', body: JSON.stringify(config) });
      setConfig(next);
      toast('HR settings saved', 'success');
    } catch (e) { toast(e.message, 'error'); }
  };

  const addSite = async () => {
    if (!siteDraft.name?.trim()) { toast('Site / location name required', 'warning'); return; }
    const sites = [...(config.sites || []), {
      id: 'site_' + Date.now().toString(36),
      name: siteDraft.name.trim(),
      state: siteDraft.state || '',
    }];
    try {
      const next = await api('/hrm/config', { method: 'POST', body: JSON.stringify({ ...config, sites }) });
      setConfig(next);
      setSiteDraft({ name: '', state: '' });
      toast('Site added', 'success');
    } catch (e) { toast(e.message, 'error'); }
  };

  const removeSite = async (id) => {
    const ok = await confirmAction({
      title: 'Remove site?',
      message: 'Employees keep their saved site text; this only removes it from the pick list.',
      confirmLabel: 'Remove',
      tone: 'danger',
    });
    if (!ok) return;
    const sites = (config.sites || []).filter((s) => s.id !== id);
    try {
      const next = await api('/hrm/config', { method: 'POST', body: JSON.stringify({ ...config, sites }) });
      setConfig(next);
      toast('Site removed', 'success');
    } catch (e) { toast(e.message, 'error'); }
  };

  const saveMinWage = async () => {
    if (!mwForm?.state) { toast('State is required', 'warning'); return; }
    if (!(Number(mwForm.basicPerDay) > 0)) { toast('Basic per day must be > 0', 'warning'); return; }
    setBusy(true);
    try {
      await api('/hrm/minwages', {
        method: 'POST',
        body: JSON.stringify({
          ...mwForm,
          basicPerDay: Number(mwForm.basicPerDay) || 0,
          daComponent: Number(mwForm.daComponent) || 0,
          effectiveFrom: mwForm.effectiveFrom || new Date().toISOString().slice(0, 10),
        }),
      });
      toast(`Min wage saved — ${mwForm.state} / ${mwForm.skillCategory}`, 'success');
      setMwForm(null);
      loadMinWages();
    } catch (e) { toast(e.message, 'error'); }
    setBusy(false);
  };

  
  const generatePayslip = async (emp, payRow) => {
    try {
      const [{ jsPDF }, prof] = await Promise.all([
        import('jspdf'),
        getProfile().catch(() => ({})),
      ]);
      const cfg = config || {};
      const pfRate = Number(cfg.pfEmployeePercent ?? 12) / 100;
      const esiRate = Number(cfg.esiEmployeePercent ?? 0.75) / 100;
      const days = Number(payRow?.payableDays ?? payRow?.daysWorked ?? payRow?.workingDays ?? payRow?.presentDays ?? 0) || 0;
      const daily = Number(payRow?.dailyRate ?? emp.dailyRate ?? (Number(emp.basic || 0) / 26)) || 0;
      const basic = Number(payRow?.basicEarned ?? payRow?.basic ?? emp.basic ?? 0) || 0;
      const da = Number(payRow?.daEarned ?? payRow?.da ?? payRow?.dearness ?? emp.da ?? 0) || 0;
      const hra = Number(payRow?.hraEarned ?? payRow?.hra ?? emp.hra ?? 0) || 0;
      const allow = Number(payRow?.allowancesEarned ?? payRow?.allowances ?? emp.allowances ?? 0) || 0;
      const otPay = Number(payRow?.otPay ?? 0) || 0;
      let totalEarn = Number(payRow?.grossEarnings ?? payRow?.gross ?? payRow?.totalEarnings ?? 0) || 0;
      if (!totalEarn) totalEarn = basic + da + hra + allow + otPay;
      if (!totalEarn && daily && days) totalEarn = Math.round(daily * days);
      const pf = Number(payRow?.pfEE ?? payRow?.pfEmployee ?? 0) || 0;
      const esi = Number(payRow?.esiEE ?? payRow?.esiEmployee ?? 0) || 0;
      const pt = Number(payRow?.pt ?? 0) || 0;
      const otherDed = Number(payRow?.otherDed ?? 0) || 0;
      const totalDed = pf + esi + pt + otherDed;
      const net = Number(payRow?.netSalary ?? Math.max(0, totalEarn - totalDed)) || 0;
      const monthLabel = `${MONTH_NAMES[month - 1]} ${year}`.toUpperCase();
      const from = payRow?.periodFrom || `01/${String(month).padStart(2, '0')}/${year}`;
      const to = payRow?.periodTo || `${new Date(year, month, 0).getDate()}/${String(month).padStart(2, '0')}/${year}`;
      let words = String(Math.round(net));
      try {
        if (typeof numberToWords === 'function') {
          words = String(numberToWords(Math.round(net)) || '')
            .replace(/\bRupees?\b/gi, '')
            .replace(/\bOnly\b/gi, '')
            .replace(/\s+/g, ' ')
            .trim() || String(Math.round(net));
        }
      } catch { /* ignore */ }
      const safe = (s) => String(s ?? '')
        .replace(/₹/g, 'Rs. ')
        .replace(/[\u2013\u2014\u2212]/g, '-')
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/[\u201c\u201d]/g, '"')
        .replace(/[^\x09\x0a\x0d\x20-\x7e]/g, ' ');
      const money = (n) => 'Rs. ' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

      const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
      const pageW = doc.internal.pageSize.getWidth();
      const mx = 14;
      const usableW = pageW - mx * 2;
      const activeProf = { ...(prof || {}), businessName: prof?.businessName || cfg.employerName || cfg.businessName || 'SD Dynamics' };

      let y = drawUniversalDocHeader(doc, {
        profile: activeProf,
        title: 'SALARY PAYSLIP',
        subtitle: `For the Month of ${monthLabel} (${from} to ${to})`,
        pageW,
        marginX: mx,
        accentRgb: [30, 58, 138],
        centered: false,
      });

      // Employee details 2-column card
      const infoRows = [
        ['Employee Name', emp.name || '—', 'Employee Code', emp.employeeCode || '—'],
        ['Designation', emp.designation || emp.category || '—', 'Site / Location', emp.site || '—'],
        ['UAN (EPFO)', emp.uan || '—', 'ESIC IP No.', emp.esicNumber || emp.esic || '—'],
        ['Bank / IFSC', [emp.bankName, emp.ifsc].filter(Boolean).join(' / ') || '—', 'Account No.', emp.accountNumber ? maskId(emp.accountNumber, 4) : '—'],
        ['Payable Days', String(days), 'Daily Rate', daily ? money(daily) : '—'],
      ];
      const rowH = 7.2;
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.22);
      doc.rect(mx, y, usableW, infoRows.length * rowH, 'S');
      infoRows.forEach((ir, i) => {
        const ry = y + i * rowH;
        if (i > 0) doc.line(mx, ry, mx + usableW, ry);
        doc.setFillColor(248, 250, 252);
        doc.rect(mx, ry, 34, rowH, 'F');
        doc.rect(mx + usableW / 2, ry, 34, rowH, 'F');
        doc.line(mx + 34, ry, mx + 34, ry + rowH);
        doc.line(mx + usableW / 2, ry, mx + usableW / 2, ry + rowH);
        doc.line(mx + usableW / 2 + 34, ry, mx + usableW / 2 + 34, ry + rowH);
        doc.setFont('helvetica', 'bold'); doc.setFontSize(7.4); doc.setTextColor(71, 85, 105);
        doc.text(safe(ir[0]), mx + 2.5, ry + 4.8);
        doc.text(safe(ir[2]), mx + usableW / 2 + 2.5, ry + 4.8);
        doc.setFont('helvetica', 'normal'); doc.setFontSize(8.2); doc.setTextColor(15, 23, 42);
        doc.text(doc.splitTextToSize(safe(ir[1]), usableW / 2 - 38)[0] || '', mx + 36.5, ry + 4.8);
        doc.text(doc.splitTextToSize(safe(ir[3]), usableW / 2 - 38)[0] || '', mx + usableW / 2 + 36.5, ry + 4.8);
      });
      y += infoRows.length * rowH + 8;

      // Earnings vs Deductions table
      const colW = [usableW * 0.32, usableW * 0.18, usableW * 0.32, usableW * 0.18];
      doc.setFillColor(30, 58, 138);
      doc.rect(mx, y, usableW, 8, 'F');
      doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(255, 255, 255);
      let cx = mx;
      ['Earnings', 'Amount', 'Deductions', 'Amount'].forEach((h, i) => {
        doc.text(h, i % 2 === 1 ? cx + colW[i] - 3 : cx + 3, y + 5.4, { align: i % 2 === 1 ? 'right' : 'left' });
        cx += colW[i];
      });
      y += 8;
      const lines = [
        ['Basic Wages', money(basic), `Provident Fund (${(pfRate * 100).toFixed(0)}%)`, money(pf)],
        ['Dearness Allowance (DA)', money(da), `ESIC (${(esiRate * 100).toFixed(2)}%)`, money(esi)],
        ['HRA', money(hra), 'Professional Tax (PT)', money(pt)],
        ['Other Allowances', money(allow), 'Advances / Other Ded.', money(otherDed)],
        ['Overtime Pay', money(otPay), '', ''],
      ];
      lines.forEach((ln, idx) => {
        if (idx % 2 === 1) { doc.setFillColor(248, 250, 252); doc.rect(mx, y, usableW, 7.2, 'F'); }
        doc.setDrawColor(203, 213, 225); doc.rect(mx, y, usableW, 7.2, 'S');
        cx = mx;
        ln.forEach((val, ci) => {
          if (ci > 0) doc.line(cx, y, cx, y + 7.2);
          doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(15, 23, 42);
          if (val) doc.text(safe(val), ci % 2 === 1 ? cx + colW[ci] - 3 : cx + 3, y + 4.9, { align: ci % 2 === 1 ? 'right' : 'left' });
          cx += colW[ci];
        });
        y += 7.2;
      });
      // Totals row
      doc.setFillColor(239, 246, 255);
      doc.rect(mx, y, usableW, 8.2, 'FD');
      cx = mx;
      ['Total Earnings', money(totalEarn), 'Total Deductions', money(totalDed)].forEach((val, ci) => {
        if (ci > 0) doc.line(cx, y, cx, y + 8.2);
        doc.setFont('helvetica', 'bold'); doc.setFontSize(8.4); doc.setTextColor(30, 58, 138);
        doc.text(safe(val), ci % 2 === 1 ? cx + colW[ci] - 3 : cx + 3, y + 5.5, { align: ci % 2 === 1 ? 'right' : 'left' });
        cx += colW[ci];
      });
      y += 14;

      // Net Pay highlight box
      doc.setFillColor(236, 253, 245);
      doc.setDrawColor(16, 185, 129);
      doc.setLineWidth(0.4);
      doc.roundedRect(mx, y, usableW, 17, 2, 2, 'FD');
      doc.setFont('helvetica', 'bold'); doc.setFontSize(12); doc.setTextColor(6, 95, 70);
      doc.text(`NET PAY: ${money(net)}`, mx + 5, y + 7.2);
      doc.setFont('helvetica', 'italic'); doc.setFontSize(8); doc.setTextColor(4, 120, 87);
      doc.text(`Amount in Words: Rupees ${safe(words)} Only`, mx + 5, y + 13);
      y += 28;

      // Computer-generated payslip — physical signature not required
      const noteY = Math.min(Math.max(y + 18, 252), 270);
      doc.setFont('helvetica', 'italic'); doc.setFontSize(8.5); doc.setTextColor(71, 85, 105);
      doc.text('This is a computer-generated payslip; physical signature not required.', pageW / 2, noteY, { align: 'center' });

      drawUniversalDocFooter(doc, {
        label: `Salary Payslip · ${emp.employeeCode || emp.name || 'EMP'} · ${MONTH_NAMES[month - 1]} ${year}`,
        pageW,
        marginX: mx,
        showJurisdiction: false,
      });

      const code = String(emp.employeeCode || emp.id || 'EMP').replace(/[/\\?%*:|"<>]/g, '-');
      const slipName = `Payslip-${code}-${year}-${String(month).padStart(2, '0')}.pdf`;
      doc.save(slipName);
      toast(`Downloaded ${slipName}`, 'success');
    } catch (e) {
      toast(e?.message || 'Payslip PDF generation failed', 'error');
    }
  };


  const deleteMinWage = async (m) => {
    const ok = await confirmAction({
      title: 'Delete min-wage row?',
      message: `${m.state} · ${m.skillCategory}`,
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await api(`/hrm/minwages/${encodeURIComponent(m.id)}`, { method: 'DELETE' });
      toast('Min wage deleted', 'success');
      loadMinWages();
    } catch (e) { toast(e.message, 'error'); }
  };

  const hrmPipeline = useMemo(() => {
    const active = employees.filter((e) => e.isActive !== false && !e.deleted);
    const hasAtt = Array.isArray(attRows) && attRows.length > 0;
    const hasPay = Array.isArray(payroll?.rows) && payroll.rows.length > 0;
    const pfRows = (payroll?.rows || []).filter((r) => Number(r.pfEE || 0) > 0 || Number(r.pfER || 0) > 0);
    const esiRows = (payroll?.rows || []).filter((r) => Number(r.esiEE || 0) > 0 || Number(r.esiER || 0) > 0);
    const reasonsEcr = [];
    if (!active.length) reasonsEcr.push('No active employees');
    else if (!hasPay) reasonsEcr.push('Process payroll for ' + MONTH_NAMES[month - 1] + ' ' + year + ' first');
    else if (!pfRows.length) reasonsEcr.push('No PF amounts in payroll (check UAN / PF flag / basic)');
    const reasonsEsic = [];
    if (!active.length) reasonsEsic.push('No active employees');
    else if (!hasPay) reasonsEsic.push('Process payroll for this month first');
    else if (!esiRows.length) reasonsEsic.push('No ESI amounts (gross above ceiling or ESI off)');
    return {
      hasAtt, hasPay, canEcr: pfRows.length > 0, canEsic: esiRows.length > 0,
      reasonsEcr, reasonsEsic,
      steps: [
        { ok: active.length > 0, label: 'Employees', detail: active.length + ' active' },
        { ok: hasAtt, label: 'Attendance', detail: hasAtt ? 'Ready' : 'Load & save' },
        { ok: hasPay, label: 'Payroll', detail: hasPay ? (payroll.rows.length + ' rows') : 'Process' },
        { ok: pfRows.length > 0, label: 'ECR', detail: pfRows.length ? 'Ready' : 'Blocked' },
        { ok: esiRows.length > 0, label: 'ESIC', detail: esiRows.length ? 'Ready' : 'Blocked' },
      ],
    };
  }, [employees, attRows, payroll, month, year]);

  const filtered = employees.filter((e) =>
    !q || [e.name, e.employeeCode, e.department, e.site, e.state, e.uan, e.mobile].join(' ').toLowerCase().includes(q.toLowerCase())
  );

  const tabs = [
    { id: 'dashboard', label: 'Overview' },
    { id: 'directory', label: 'Employees' },
    { id: 'attendance', label: 'Attendance' },
    { id: 'leave', label: 'Leave' },
    { id: 'payroll', label: 'Payroll' },
    { id: 'statutory', label: 'Statutory downloads' },
    { id: 'minwages', label: 'Min Wages' },
    { id: 'settings', label: 'HR Settings' },
  ];

  const periodBar = (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
      <select className="form-input" style={{ width: 90 }} value={month} onChange={(e) => setMonth(Number(e.target.value))}>
        {MONTHS.map((m) => <option key={m} value={m}>{MONTH_NAMES[m - 1]}</option>)}
      </select>
      <input className="form-input" type="number" style={{ width: 90 }} value={year} onChange={(e) => setYear(Number(e.target.value) || year)} />
    </div>
  );

  return (
    <div className="page-content hrm-page" style={{ width: '100%', maxWidth: '100%' }}>
      <div className="page-header" style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 className="page-title">HRMS</h1>
          <p className="page-subtitle">
            India-ready workforce · Attendance · Payroll · EPFO ECR · ESIC · Min wages · Wages register
          </p>
        </div>
        {periodBar}
      </div>

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 }}>
        {tabs.map((t) => (
          <button key={t.id} type="button"
            className={`btn btn-sm ${tab === t.id ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setTab(t.id)}>{t.label}</button>
        ))}
      </div>

      {tab === 'dashboard' && (
        <div>
          <div className="stats-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: 12, marginBottom: 16 }}>
            {[
              ['Active workforce', dash?.activeEmployees ?? '—'],
              ['Gross payroll', dash ? `₹${Number(dash.monthlyCost).toLocaleString('en-IN')}` : '—'],
              ['Missing salary runs', dash?.missingSal ?? '—'],
              ['PF eligible / liability', dash ? `${dash.pfEligible} / ₹${Number(dash.pfLiability).toLocaleString('en-IN')}` : '—'],
            ].map(([label, val]) => (
              <div key={label} className="stat-card glass-panel" style={{ padding: 16 }}>
                <p className="stat-label" style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--text-muted)' }}>{label}</p>
                <h2 className="stat-value" style={{ margin: 0, fontSize: 22 }}>{val}</h2>
              </div>
            ))}
          </div>
          <div className="glass-panel" style={{ padding: 16, marginBottom: 12 }}>
            <p className="text-muted" style={{ margin: 0, fontSize: 13 }}>
              <strong>Indian compliance path:</strong> 1) Add employees with State, Site, UAN / ESIC ·
              2) Mark attendance (P / A / H / W / PL) · 3) Process payroll · 4) Download ECR / ESIC and registers from Statutory downloads.
              PF employee share 12%; EPS capped; ESI 0.75% + 3.25% employer when gross ≤ ESI wage ceiling.
            </p>
          </div>
          <div className="glass-panel" style={{ padding: 16, marginBottom: 12 }}>
            <h3 style={{ marginTop: 0, fontSize: 14 }}>This month pipeline ({MONTH_NAMES[month - 1]} {year})</h3>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {hrmPipeline.steps.map((s) => (
                <span key={s.label} style={{
                  fontSize: 12, padding: '6px 10px', borderRadius: 8,
                  border: '1px solid var(--border)',
                  background: s.ok ? 'var(--success-light, #ecfdf5)' : 'var(--bg-muted, #f8fafc)',
                  color: s.ok ? '#047857' : 'var(--text-muted)',
                }}>{s.ok ? '✓' : '○'} {s.label}: {s.detail}</span>
              ))}
            </div>
            <div style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setTab('directory')}>Employees</button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setTab('attendance')}>Attendance</button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setTab('payroll')}>Payroll</button>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setTab('statutory')}>Statutory</button>
            </div>
          </div>
          <div className="glass-panel" style={{ padding: 16 }}>
            <h3 style={{ marginTop: 0, fontSize: 14 }}>Site / department distribution</h3>
            <table className="data-table" style={{ width: '100%' }}>
              <thead><tr><th>Site / Dept</th><th className="text-end">Headcount</th></tr></thead>
              <tbody>
                {(dash?.siteDistribution || []).map((s) => (
                  <tr key={s.name}><td>{s.name}</td><td className="text-end">{s.count}</td></tr>
                ))}
                {!dash?.siteDistribution?.length && <tr><td colSpan={2} className="text-muted">No employees yet — open Employees tab</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'directory' && (
        <div>
          <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
            <input className="form-input" placeholder="Search name, code, UAN, site…" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 280 }} />
            <button type="button" className="btn btn-primary" onClick={() => setForm(emptyEmp())}>+ Employee</button>
          </div>
          <div className="glass-panel" style={{ overflow: 'auto' }}>
            <table className="data-table" style={{ width: '100%' }}>
              <thead>
                <tr>
                  <th>Code</th><th>Name</th><th>State / Site</th><th>Designation</th>
                  <th>UAN</th><th>Basic</th><th>PF</th><th>ESI</th><th>Status</th><th></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((e) => (
                  <tr key={e.id}>
                    <td>{e.employeeCode}</td>
                    <td className="font-medium">{e.name}</td>
                    <td>{[e.state, e.site || e.department].filter(Boolean).join(' · ') || '—'}</td>
                    <td>{e.designation || '—'}</td>
                    <td title={e.uan || ''}>{maskId(e.uan)}</td>
                    <td className="text-end">{Number(e.basic || 0).toLocaleString('en-IN')}</td>
                    <td>{e.pfApplicable ? 'Y' : 'N'}</td>
                    <td>{e.esiApplicable ? 'Y' : 'N'}</td>
                    <td>{e.isActive === false ? 'Inactive' : 'Active'}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setForm({ ...emptyEmp(), ...e })}>Edit</button>{' '}
                      <button type="button" className="btn btn-secondary btn-sm" style={{ color: '#dc2626' }} onClick={() => deleteEmp(e)}>Delete</button>
                    </td>
                  </tr>
                ))}
                {!filtered.length && <tr><td colSpan={10} className="text-muted" style={{ textAlign: 'center' }}>No employees</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'attendance' && (() => {
        const visibleAttRows = attRows.filter((r) => {
          const emp = employees.find((e) => e.id === r.empId);
          if (attSiteId && emp?.siteId !== attSiteId && emp?.site !== (config.sites || []).find((s) => s.id === attSiteId)?.name) return false;
          if (attSearch.trim()) {
            const q = attSearch.trim().toLowerCase();
            if (!`${r.empName || ''} ${r.employeeCode || ''}`.toLowerCase().includes(q)) return false;
          }
          return true;
        });
        const WEEK_SHORT = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
        const totalPayDays = visibleAttRows.reduce((s, r) => s + (Number(r.payableDays) || 0), 0);
        const totalOt = visibleAttRows.reduce((s, r) => s + (Number(r.otHours) || 0), 0);
        const totalPres = visibleAttRows.reduce((s, r) => {
          let c = 0;
          for (let d = 1; d <= daysInMonth; d++) if (String(r.days?.['D' + d] || '').toUpperCase() === 'P') c++;
          return s + c;
        }, 0);
        const avgPres = visibleAttRows.length ? (totalPres / visibleAttRows.length).toFixed(1) : '0';
        return (
        <div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10, marginBottom: 10 }}>
            {[
              ['Staff Shown', visibleAttRows.length, '#2563eb'],
              ['Avg Present Days', avgPres, '#059669'],
              ['Total Payable Days', totalPayDays.toFixed(1).replace(/\.0$/, ''), '#0f766e'],
              ['Total OT Hours', totalOt.toFixed(1).replace(/\.0$/, ''), '#7c3aed'],
              ['Payroll Status', payroll?.locked ? 'LOCKED' : 'OPEN', payroll?.locked ? '#dc2626' : '#059669'],
            ].map(([lbl, val, col]) => (
              <div key={lbl} style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border, #e2e8f0)', background: 'var(--surface, #fff)' }}>
                <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em', color: 'var(--text-muted)' }}>{lbl}</div>
                <div style={{ fontSize: 19, fontWeight: 800, color: col, marginTop: 2 }}>{val}</div>
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', padding: '12px 14px', border: '1px solid var(--border, #e2e8f0)', borderRadius: 12, background: 'var(--surface, #fff)' }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={buildAttGrid}>Load grid</button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => fillAll('P')}>Fill All P</button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={fillSundays}>Sundays = W</button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => fillAll('A')}>Fill All A</button>
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={saveAtt}>Save attendance</button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => downloadHrmReport(`/api/hrm/reports/attendance?month=${month}&year=${year}`, `attendance-${year}-${month}.csv`)}>CSV</button>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              {(config.sites || []).length > 0 && (
                <select className="form-input" style={{ height: 30, fontSize: 12, minWidth: 140, padding: '2px 8px' }} value={attSiteId} onChange={(e) => setAttSiteId(e.target.value)}>
                  <option value="">All sites</option>
                  {(config.sites || []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              )}
              <input type="search" className="form-input" placeholder="Search staff…" value={attSearch} onChange={(e) => setAttSearch(e.target.value)} style={{ height: 30, fontSize: 12, width: 155, padding: '2px 8px' }} />
            </div>
            <div style={{ width: '100%', fontSize: 11.5, color: 'var(--text-muted)', display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <span>Click a day header (<strong>1–{daysInMonth}</strong>) to toggle column P↔W · Double-click any cell to cycle:</span>
              {[['P', 'Present'], ['A', 'Absent'], ['H', 'Half'], ['W', 'Off'], ['PL', 'Leave']].map(([c, l]) => {
                const st = dayStyle(c);
                return <span key={c} style={{ background: st.bg, color: st.fg, border: `1px solid ${st.bd}`, padding: '1px 6px', borderRadius: 4, fontWeight: 700, fontSize: 10.5 }}>{c} {l}</span>;
              })}
            </div>
          </div>
          <div className="glass-panel" style={{ overflow: 'auto', maxHeight: 'calc(100vh - 250px)', minHeight: 'min(480px, calc(100vh - 300px))', borderRadius: 12, width: '100%', maxWidth: '100%' }}>
            <table className="data-table" style={{ width: 'max-content', minWidth: '100%', fontSize: 12, borderCollapse: 'separate', borderSpacing: 0 }}>
              <thead>
                <tr>
                  <th style={{ position: 'sticky', left: 0, background: 'var(--surface, #fff)', zIndex: 3, minWidth: 185, width: 185, boxShadow: '2px 0 4px rgba(15,23,42,0.05)' }}>Employee</th>
                  {Array.from({ length: daysInMonth }, (_, i) => {
                    const dow = new Date(year, month - 1, i + 1).getDay();
                    const isSun = dow === 0;
                    return (
                      <th key={i} onClick={() => fillColumn(i + 1)} title={`Click to toggle Day ${i + 1} (${WEEK_SHORT[dow]}) between P & W`} style={{ width: 34, minWidth: 34, textAlign: 'center', padding: '5px 2px', position: 'sticky', top: 0, zIndex: 2, background: isSun ? '#fef2f2' : 'var(--surface, #fff)', color: isSun ? '#b91c1c' : undefined, cursor: 'pointer', lineHeight: 1.15 }}>
                        <div style={{ fontWeight: 700 }}>{i + 1}</div>
                        <div style={{ fontSize: 9.5, fontWeight: 600, opacity: 0.8 }}>{WEEK_SHORT[dow]}</div>
                      </th>
                    );
                  })}
                  <th style={{ minWidth: 38, textAlign: 'center', color: '#166534' }}>P</th>
                  <th style={{ minWidth: 38, textAlign: 'center', color: '#991b1b' }}>A</th>
                  <th style={{ minWidth: 38, textAlign: 'center', color: '#0369a1' }}>W</th>
                  <th style={{ minWidth: 68, whiteSpace: 'nowrap', textAlign: 'right' }}>Pay days</th>
                  <th title="Overtime hours for payroll" style={{ minWidth: 78, whiteSpace: 'nowrap' }}>OT hrs</th>
                </tr>
              </thead>
              <tbody>
                {visibleAttRows.map((r) => {
                  let pCnt = 0, aCnt = 0, wCnt = 0;
                  for (let d = 1; d <= daysInMonth; d++) {
                    const v = String(r.days?.['D' + d] || '').toUpperCase();
                    if (v === 'P') pCnt++;
                    else if (v === 'A') aCnt++;
                    else if (v === 'W') wCnt++;
                  }
                  return (
                  <tr key={r.empId}>
                    <td style={{ position: 'sticky', left: 0, background: 'var(--surface, #fff)', fontWeight: 600, minWidth: 185, width: 185, zIndex: 1, boxShadow: '2px 0 4px rgba(15,23,42,0.05)', whiteSpace: 'nowrap' }}>
                      {r.empName || r.employeeCode}
                      {r.employeeCode && r.empName && <span style={{ display: 'block', fontSize: 10, color: 'var(--text-muted)', fontWeight: 400 }}>{r.employeeCode}</span>}
                    </td>
                    {Array.from({ length: daysInMonth }, (_, i) => {
                      const k = 'D' + (i + 1);
                      const val = r.days?.[k] || '';
                      const st = dayStyle(val);
                      const isSun = new Date(year, month - 1, i + 1).getDay() === 0;
                      return (
                        <td key={k} style={{ padding: '3px 2px', minWidth: 34, textAlign: 'center', background: isSun ? 'rgba(254,242,242,0.6)' : undefined }}>
                          <input
                            value={val}
                            onDoubleClick={() => cycleDay(r.empId, k, val)}
                            onChange={(e) => setDay(r.empId, k, e.target.value.slice(0, 2))}
                            style={{ width: 30, minWidth: 30, height: 28, boxSizing: 'border-box', textAlign: 'center', fontSize: 11, fontWeight: 700, padding: '2px 1px', borderRadius: 6, border: `1px solid ${st.bd}`, background: st.bg, color: st.fg, cursor: 'pointer' }}
                            maxLength={2}
                          />
                        </td>
                      );
                    })}
                    <td style={{ textAlign: 'center', fontWeight: 700, color: '#166534' }}>{pCnt}</td>
                    <td style={{ textAlign: 'center', fontWeight: 700, color: aCnt ? '#991b1b' : '#94a3b8' }}>{aCnt}</td>
                    <td style={{ textAlign: 'center', fontWeight: 700, color: wCnt ? '#0369a1' : '#94a3b8' }}>{wCnt}</td>
                    <td className="text-end" style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{r.payableDays}</td>
                    <td>
                      <input
                        className="form-input"
                        type="number"
                        min={0}
                        step={0.5}
                        style={{ width: 64, minWidth: 64, padding: '4px 6px', fontSize: 12, borderRadius: 6 }}
                        value={r.otHours ?? 0}
                        onChange={(e) => {
                          const v = e.target.value;
                          setAttRows((prev) => prev.map((row) => row.empId === r.empId ? { ...row, otHours: v } : row));
                        }}
                      />
                    </td>
                  </tr>
                  );
                })}
                {!visibleAttRows.length && (
                  <tr><td colSpan={daysInMonth + 6} className="text-muted" style={{ textAlign: 'center', padding: 24 }}>{attRows.length ? 'No staff match filter' : 'Click Load grid'}</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
        );
      })()}

      {tab === 'payroll' && (
        <div>
          <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
            <button type="button" className="btn btn-primary" disabled={busy || !!payroll?.locked} onClick={processPayroll}>Process payroll</button>
            {payroll?.locked
              ? <button type="button" className="btn btn-secondary" style={{ color: '#b45309', borderColor: '#fcd34d' }} onClick={unlockPayroll}>Unlock month</button>
              : <button type="button" className="btn btn-secondary" onClick={lockPayroll}>Lock month</button>
            }
            <button type="button" className="btn btn-secondary" onClick={() => downloadHrmReport(`/api/hrm/reports/wages?month=${month}&year=${year}`, `wages-${year}-${month}.csv`)}>Wages register CSV</button>
            <button type="button" className="btn btn-secondary" onClick={() => {
              const pRows = payroll?.rows || [];
              if (!pRows.length) { toast('Process payroll first', 'warning'); return; }
              const empMap = Object.fromEntries((employees || []).map(e => [String(e.id), e]));
              const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
              const hdr = ['Beneficiary Name', 'Employee Code', 'Bank Name', 'Account Number', 'IFSC Code', 'Amount (INR)', 'Mode', 'Narration'];
              const lines = [hdr.map(esc).join(',')];
              let missingBank = 0;
              pRows.forEach(r => {
                const emp = empMap[String(r.empId)] || {};
                const acc = String(emp.accountNumber || '').trim();
                const ifsc = String(emp.ifsc || '').trim();
                if (!acc || !ifsc) missingBank++;
                lines.push([
                  emp.name || r.name || '',
                  r.employeeCode || emp.employeeCode || '',
                  emp.bankName || '',
                  acc ? "'" + acc : '',
                  ifsc.toUpperCase(),
                  Number(r.netSalary || 0).toFixed(2),
                  'NEFT',
                  `Salary ${MONTH_NAMES[month - 1]} ${year} - ${r.employeeCode || emp.name || ''}`,
                ].map(esc).join(','));
              });
              const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
              const u = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = u;
              a.download = `salary-neft-${year}-${String(month).padStart(2, '0')}.csv`;
              document.body.appendChild(a); a.click(); a.remove();
              setTimeout(() => URL.revokeObjectURL(u), 3000);
              toast(missingBank ? `Exported NEFT CSV (${missingBank} employee(s) missing bank/IFSC)` : 'Exported bank NEFT payout CSV', missingBank ? 'warning' : 'success');
            }}>Bank NEFT CSV</button>
            {payroll?.locked && <span style={{ color: '#dc2626', fontWeight: 700, alignSelf: 'center', fontSize: 12, padding: '2px 8px', borderRadius: 999, background: '#fef2f2', border: '1px solid #fecaca' }}>🔒 LOCKED</span>}
            {payroll?.glJournalId && <span style={{ color: '#059669', fontSize: 12, fontWeight: 600, alignSelf: 'center' }}>· GL Posted ✓</span>}
            <span style={{ width: 1, height: 24, background: 'var(--border, #e2e8f0)', margin: '0 4px' }} />
            <select id="sd-payslip-emp" className="form-input" style={{ maxWidth: 240, height: 36 }}>
              <option value="">Payslip — select employee…</option>
              {(employees || []).filter(e => e.isActive !== false && !e.deleted).map(e => (
                <option key={e.id} value={e.id}>{e.name} ({e.employeeCode || e.uan || '—'})</option>
              ))}
            </select>
            <button type="button" className="btn btn-secondary" onClick={() => {
              const id = document.getElementById('sd-payslip-emp')?.value;
              const emp = (employees || []).find(e => String(e.id) === String(id));
              if (!emp) { toast('Select an employee for payslip', 'warning'); return; }
              const rows = payroll?.rows || payroll?.employees || (Array.isArray(payroll) ? payroll : []) || [];
              const row = rows.find(r => String(r.employeeId || r.empId || r.id) === String(emp.id)) || {};
              generatePayslip(emp, row);
            }}>Download PDF payslip</button>
          </div>
          <div className="glass-panel" style={{ overflow: 'auto' }}>
            <table className="data-table" style={{ width: '100%' }}>
              <thead>
                <tr>
                  <th>Code</th><th>Name</th><th className="text-end">Days</th>
                  <th className="text-end">Gross</th><th className="text-end">PF EE</th>
                  <th className="text-end">ESI EE</th><th className="text-end">OT</th><th className="text-end">Net</th><th></th>
                </tr>
              </thead>
              <tbody>
                {(payroll?.rows || []).map((r) => (
                  <tr key={r.empId}>
                    <td>{r.employeeCode}</td>
                    <td>{r.name}</td>
                    <td className="text-end" style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{r.payableDays}</td>
                    <td className="text-end">{Number(r.grossEarnings || 0).toLocaleString('en-IN')}</td>
                    <td className="text-end">{Number(r.pfEE || 0).toLocaleString('en-IN')}</td>
                    <td className="text-end">{Number(r.esiEE || 0).toLocaleString('en-IN')}</td>
                    <td className="text-end">{Number(r.otPay || 0).toLocaleString('en-IN')}</td>
                    <td className="text-end" style={{ fontWeight: 600 }}>{Number(r.netSalary || 0).toLocaleString('en-IN')}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => {
                        const emp = (employees || []).find(e => String(e.id) === String(r.empId));
                        if (emp) generatePayslip(emp, r);
                      }}>Payslip</button>
                    </td>
                  </tr>
                ))}
                {!payroll?.rows?.length && (
                  <tr><td colSpan={9} className="text-muted">No payroll — save attendance then Process</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'minwages' && (
        <div>
          <p className="text-muted">
            State minimum wages (basic + DA per day) by skill category — used for payroll underpayment warnings under Indian labour rules.
          </p>
          <button type="button" className="btn btn-primary" style={{ marginBottom: 12 }} onClick={() => setMwForm({
            state: '', skillCategory: 'Unskilled', basicPerDay: '', daComponent: '', effectiveFrom: new Date().toISOString().slice(0, 10),
          })}>+ Min wage</button>
          <div className="glass-panel" style={{ overflow: 'auto' }}>
            <table className="data-table" style={{ width: '100%' }}>
              <thead>
                <tr><th>State</th><th>Skill</th><th className="text-end">Basic/day</th><th className="text-end">DA</th><th>From</th><th></th></tr>
              </thead>
              <tbody>
                {minWages.map((m) => (
                  <tr key={m.id}>
                    <td>{m.state}</td>
                    <td>{m.skillCategory}</td>
                    <td className="text-end">{m.basicPerDay}</td>
                    <td className="text-end">{m.daComponent}</td>
                    <td>{m.effectiveFrom || '—'}</td>
                    <td>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setMwForm({ ...m })}>Edit</button>{' '}
                      <button type="button" className="btn btn-secondary btn-sm" style={{ color: '#dc2626' }} onClick={() => deleteMinWage(m)}>Delete</button>
                    </td>
                  </tr>
                ))}
                {!minWages.length && <tr><td colSpan={6} className="text-muted">No rows yet</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Statutory downloads — portal filings + registers (single surface) */}
      {(tab === 'statutory' || tab === 'filings' || tab === 'registers' || tab === 'exports') && (
        <div className="glass-panel" style={{ padding: 20, width: '100%', maxWidth: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12, marginBottom: 8 }}>
            <div>
              <h3 style={{ marginTop: 0, marginBottom: 4 }}>Statutory downloads — {MONTH_NAMES[month - 1]} {year}</h3>
              <p className="text-muted" style={{ fontSize: 13, margin: 0, maxWidth: 720 }}>
                Process <strong>Payroll</strong> (and mark attendance) for this month first. Portal files go to EPFO / ESIC;
                registers are for inspection and internal books. API report math is unchanged.
              </p>
            </div>
            {periodBar}
          </div>

          <h4 style={{ margin: '16px 0 8px', fontSize: '0.8rem', letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--text-muted)' }}>Portal filings — EPFO &amp; ESIC Standards</h4>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 12 }}>
            <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 14, background: 'var(--surface, #fff)' }}>
              <div style={{ fontWeight: 700, fontSize: '0.9rem', marginBottom: 6 }}>EPFO — Regular ECR (.txt)</div>
              <p className="text-muted" style={{ fontSize: 12, margin: '0 0 12px', lineHeight: 1.4 }}>
                Official 11-column <code>#~#</code> file (UAN, Gross, EPF/EPS/EDLI wages, EE/EPS/ER shares, real NCP days).
              </p>
              {hrmPipeline.canEcr ? (
                <button type="button" className="btn btn-primary" onClick={() => downloadHrmReport(`/api/hrm/reports/ecr?month=${month}&year=${year}`, `epfo-ecr-${year}-${month}.txt`)}>
                  Download EPFO ECR (.txt)
                </button>
              ) : (
                <button type="button" className="btn btn-secondary" disabled title={hrmPipeline.reasonsEcr.join('; ')}>Download EPFO ECR (.txt)</button>
              )}
              {!hrmPipeline.canEcr && (
                <p className="text-muted" style={{ fontSize: 11, margin: '8px 0 0' }}>{hrmPipeline.reasonsEcr[0]}</p>
              )}
            </div>
            <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 14, background: 'var(--surface, #fff)' }}>
              <div style={{ fontWeight: 700, fontSize: '0.9rem', marginBottom: 6 }}>EPFO — Arrear / Supplementary ECR</div>
              <p className="text-muted" style={{ fontSize: 12, margin: '0 0 12px', lineHeight: 1.4 }}>
                Need to add missed employees or pay <strong>additional / difference PF</strong> after monthly challan payment? Build a supplementary <code>#~#</code> ECR file here.
              </p>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  const seed = (employees || [])
                    .filter(e => !e.deleted && e.isActive !== false && (!statSiteId || e.siteId === statSiteId || e.site === (config.sites || []).find(s => s.id === statSiteId)?.name))
                    .slice(0, 25)
                    .map(e => ({ empId: e.id, uan: e.uan || '', name: e.name || '', diffGross: 0, diffPfWages: 0, ncp: 0 }));
                  setArrearModal({ rows: seed.length ? seed : [{ empId: 'row_1', uan: '', name: '', diffGross: 0, diffPfWages: 0, ncp: 0 }] });
                }}
              >
                Build Arrear / Supplementary ECR
              </button>
            </div>
            <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 14, background: 'var(--surface, #fff)' }}>
              <div style={{ fontWeight: 700, fontSize: '0.9rem', marginBottom: 6 }}>EPFO — Bulk Member Registration</div>
              <p className="text-muted" style={{ fontSize: 12, margin: '0 0 12px', lineHeight: 1.4 }}>
                Pre-filled onboarding CSV (Name, Gender, DOB, Father/Husband, DOJ, Aadhaar, PAN, Bank, IFSC, UAN) ready for EPFO Unified Portal upload.
              </p>
              <button type="button" className="btn btn-secondary" onClick={() => downloadHrmReport(`/api/hrm/reports/epfo-bulk-members${statSiteId ? `?siteId=${encodeURIComponent(statSiteId)}` : ''}`, `EPFO_Bulk_Members.csv`)}>
                Download Bulk Members CSV
              </button>
            </div>
            <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 14, background: 'var(--surface, #fff)' }}>
              <div style={{ fontWeight: 700, fontSize: '0.9rem', marginBottom: 6 }}>EPFO — Bulk Member Exit (DOE)</div>
              <p className="text-muted" style={{ fontSize: 12, margin: '0 0 12px', lineHeight: 1.4 }}>
                Export exited/inactive employees with UAN, Date of Exit (DD/MM/YYYY) &amp; EPFO Reason Code (C/S/R/D/P).
              </p>
              <button type="button" className="btn btn-secondary" onClick={() => downloadHrmReport(`/api/hrm/reports/epfo-exits${statSiteId ? `?siteId=${encodeURIComponent(statSiteId)}` : ''}`, `EPFO_Member_Exits.csv`)}>
                Download Exit Update CSV
              </button>
            </div>
            <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 14, background: 'var(--surface, #fff)' }}>
              <div style={{ fontWeight: 700, fontSize: '0.9rem', marginBottom: 6 }}>ESIC — contribution statement</div>
              <p className="text-muted" style={{ fontSize: 12, margin: '0 0 12px', lineHeight: 1.4 }}>
                CSV of IP-wise ESI for eligible employees (gross within ESI ceiling). Employer code from HR Settings.
              </p>
              {hrmPipeline.canEsic ? (
                <button type="button" className="btn btn-secondary" onClick={() => downloadHrmReport(`/api/hrm/reports/esic?month=${month}&year=${year}`, `esic-${year}-${month}.csv`)}>
                  Download ESIC CSV
                </button>
              ) : (
                <button type="button" className="btn btn-secondary" disabled title={hrmPipeline.reasonsEsic.join('; ')}>Download ESIC CSV</button>
              )}
              {!hrmPipeline.canEsic && (
                <p className="text-muted" style={{ fontSize: 11, margin: '8px 0 0' }}>{hrmPipeline.reasonsEsic[0]}</p>
              )}
            </div>
          </div>

          <h4 style={{ margin: '20px 0 8px', fontSize: '0.8rem', letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--text-muted)' }}>Registers</h4>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 12 }}>
            <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 14, background: 'var(--surface, #fff)' }}>
              <div style={{ fontWeight: 700, fontSize: '0.9rem', marginBottom: 6 }}>Attendance register (CSV)</div>
              <p className="text-muted" style={{ fontSize: 12, margin: '0 0 12px', lineHeight: 1.4 }}>
                Quick day-wise attendance export (P / A / H / W / PL). Use <strong>Form T</strong> below for statutory site-specific Excel &amp; Signed PDF.
              </p>
              <button type="button" className="btn btn-secondary" onClick={() => downloadHrmReport(`/api/hrm/reports/attendance?month=${month}&year=${year}`, `attendance-${year}-${month}.csv`)}>
                Download attendance CSV
              </button>
            </div>
            <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 14, background: 'var(--surface, #fff)' }}>
              <div style={{ fontWeight: 700, fontSize: '0.9rem', marginBottom: 6 }}>Wages register (CSV)</div>
              <p className="text-muted" style={{ fontSize: 12, margin: '0 0 12px', lineHeight: 1.4 }}>
                Earnings, deductions and net pay from processed payroll. Use <strong>Form XVII</strong> below for statutory site-specific Excel &amp; Signed PDF.
              </p>
              <button type="button" className="btn btn-secondary" onClick={() => downloadHrmReport(`/api/hrm/reports/wages?month=${month}&year=${year}`, `wages-${year}-${month}.csv`)}>
                Download wages CSV
              </button>
            </div>
            <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 14, background: 'var(--surface, #fff)', gridColumn: '1 / -1' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', marginBottom: 12, justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontWeight: 700, fontSize: '0.95rem' }}>CLRA labour registers (Excel &amp; Signed PDF)</div>
                  <p className="text-muted" style={{ fontSize: 12, margin: '4px 0 0' }}>
                    Form T, XVII, XXII, XX, XXI, XXIII, XIII — automatically uses the selected site&apos;s contractor / establishment / principal employer header (or global HR Settings). PDF includes letterhead &amp; digital signature.
                  </p>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <label className="text-muted" style={{ fontSize: 12 }}>Site filter</label>
                  <select className="form-input" style={{ minWidth: 180 }} value={statSiteId} onChange={(e) => setStatSiteId(e.target.value)}>
                    <option value="">All sites</option>
                    {(config.sites || []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                  <span className="text-muted" style={{ fontSize: 12 }}>{MONTH_NAMES[month - 1]} {year}</span>
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10 }}>
                {[
                  { path: 'form-t', title: 'Form T — Muster / Attendance', tip: 'Combined muster roll cum attendance' },
                  { path: 'form-xvii', title: 'Form XVII — Wages', tip: 'Register of wages from payroll' },
                  { path: 'form-xxii', title: 'Form XXII — Advances', tip: 'Nil until advances module captures data' },
                  { path: 'form-xx', title: 'Form XX — Damage / Loss', tip: 'Nil deductions template' },
                  { path: 'form-xxi', title: 'Form XXI — Fines', tip: 'Nil fines template' },
                  { path: 'form-xxiii', title: 'Form XXIII — Overtime', tip: 'From attendance OT hrs' },
                  { path: 'form-xiii', title: 'Form XIII — Workmen', tip: 'Register of workmen employed' },
                ].map((r) => (
                  <div key={r.path} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12 }}>
                    <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>{r.title}</div>
                    <p className="text-muted" style={{ fontSize: 11, margin: '0 0 10px' }}>{r.tip}</p>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => downloadHrmReport(statUrl(r.path), `${r.path}-${year}-${month}.xls`)}>Excel</button>
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => downloadClraPdf(r)}>Signed PDF</button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
          <p className="text-muted" style={{ fontSize: 12, marginTop: 16 }}>
            Tip: validate ECR / ESIC row counts against Payroll totals for the same month before portal upload.
          </p>
        </div>
      )}



      {tab === 'leave' && (
        <div style={{ width: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
            <p className="text-muted" style={{ fontSize: 13, margin: 0 }}>
              Leave register (CL / SL / EL). Approve deducts balance on the employee master.
            </p>
            <button type="button" className="btn btn-primary" onClick={() => setLeaveForm({
              empId: '', type: 'CL', from: new Date().toISOString().slice(0, 10), to: '', days: 1, note: '',
            })}>+ Leave request</button>
          </div>
          <div className="glass-panel" style={{ overflow: 'auto', width: '100%' }}>
            <table className="data-table" style={{ width: '100%' }}>
              <thead>
                <tr><th>Employee</th><th>Type</th><th>From</th><th>To</th><th className="text-end">Days</th><th>Status</th><th></th></tr>
              </thead>
              <tbody>
                {leaveRows.map((lv) => (
                  <tr key={lv.id}>
                    <td>{lv.empName || lv.employeeCode || lv.empId}</td>
                    <td>{lv.type}</td>
                    <td>{lv.from || '—'}</td>
                    <td>{lv.to || '—'}</td>
                    <td className="text-end">{lv.days}</td>
                    <td>{lv.status}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {lv.status === 'pending' && (
                        <>
                          <button type="button" className="btn btn-primary btn-sm" onClick={async () => {
                            try {
                              await api('/hrm/leave/' + encodeURIComponent(lv.id) + '/decide', { method: 'POST', body: JSON.stringify({ status: 'approved' }) });
                              toast('Leave approved', 'success');
                              loadLeave(); loadEmployees();
                            } catch (e) { toast(e.message || 'Approve failed — is server updated with leave API?', 'error'); }
                          }}>Approve</button>{' '}
                          <button type="button" className="btn btn-secondary btn-sm" onClick={async () => {
                            try {
                              await api('/hrm/leave/' + encodeURIComponent(lv.id) + '/decide', { method: 'POST', body: JSON.stringify({ status: 'rejected' }) });
                              toast('Leave rejected', 'info');
                              loadLeave();
                            } catch (e) { toast(e.message, 'error'); }
                          }}>Reject</button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
                {!leaveRows.length && (
                  <tr><td colSpan={7} className="text-muted" style={{ textAlign: 'center', padding: 24 }}>
                    No leave requests yet. Click <strong>+ Leave request</strong> to add one.
                    If submit fails, ensure server.js includes <code>/api/hrm/leave</code> routes.
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'settings' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, width: '100%' }}>
          {/* Card 1: Employer & Statutory Codes */}
          <div className="glass-panel" style={{ padding: 18 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.02rem' }}>Employer &amp; Statutory Rules</h3>
                <p className="text-muted" style={{ fontSize: 12, margin: '2px 0 0' }}>PF ceiling default ₹15,000 · ESI gross cap ₹21,000 · drives payroll &amp; ECR/ESIC exports.</p>
              </div>
              <button type="button" className="btn btn-primary btn-sm" onClick={saveConfig}>Save HR Settings</button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Employer / establishment name</label>
                <input className="form-input" value={config.employerName || ''} onChange={(e) => setConfig({ ...config, employerName: e.target.value })} />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">EPFO establishment code</label>
                <input className="form-input" value={config.establishmentCode || ''} onChange={(e) => setConfig({ ...config, establishmentCode: e.target.value })} />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">ESIC employer code</label>
                <input className="form-input" value={config.esicCode || ''} onChange={(e) => setConfig({ ...config, esicCode: e.target.value })} />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">PF wage cap (₹)</label>
                <input className="form-input" type="number" value={config.pfCap ?? 15000} onChange={(e) => setConfig({ ...config, pfCap: Number(e.target.value) || 0 })} />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">ESI gross cap (₹)</label>
                <input className="form-input" type="number" value={config.esiCap ?? 21000} onChange={(e) => setConfig({ ...config, esiCap: Number(e.target.value) || 0 })} />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Proration</label>
                <select className="form-input" value={config.proration || 'ACTUAL'} onChange={(e) => setConfig({ ...config, proration: e.target.value })}>
                  <option value="ACTUAL">Actual calendar days</option>
                  <option value="26">26-day month</option>
                  <option value="30">30-day month</option>
                </select>
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">PF base</label>
                <select className="form-input" value={config.pfBase || 'BASIC_DA'} onChange={(e) => setConfig({ ...config, pfBase: e.target.value })}>
                  <option value="BASIC_DA">Basic + DA</option>
                  <option value="BASIC">Basic only</option>
                </select>
              </div>
            </div>
          </div>

          {/* Card 2: Default CLRA Statutory Headers */}
          <div className="glass-panel" style={{ padding: 18 }}>
            <h3 style={{ margin: '0 0 4px', fontSize: '1.02rem' }}>Default CLRA Statutory Headers</h3>
            <p className="text-muted" style={{ fontSize: 12, margin: '0 0 12px' }}>Fallback values used on CLRA Form T / XVII / XIII / XXIII when a specific site doesn&apos;t define its own header below.</p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 12 }}>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Contractor name and address</label>
                <textarea className="form-input" rows={2} value={config.contractorNameAddress || ''} onChange={(e) => setConfig({ ...config, contractorNameAddress: e.target.value })} placeholder="Name and full postal address of contractor" style={{ resize: 'vertical', minHeight: 58 }} />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Nature and location of work</label>
                <textarea className="form-input" rows={2} value={config.natureLocationOfWork || ''} onChange={(e) => setConfig({ ...config, natureLocationOfWork: e.target.value })} placeholder="Nature of work and site/location address" style={{ resize: 'vertical', minHeight: 58 }} />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Establishment where contract work is carried on</label>
                <textarea className="form-input" rows={2} value={config.contractEstablishmentNameAddress || ''} onChange={(e) => setConfig({ ...config, contractEstablishmentNameAddress: e.target.value })} placeholder="Establishment name, site address, village/taluk/district/state/PIN" style={{ resize: 'vertical', minHeight: 58 }} />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Name and address of principal employer</label>
                <textarea className="form-input" rows={2} value={config.principalEmployerNameAddress || ''} onChange={(e) => setConfig({ ...config, principalEmployerNameAddress: e.target.value })} placeholder="Principal employer's legal name and full address" style={{ resize: 'vertical', minHeight: 58 }} />
              </div>
            </div>
          </div>

          {/* Card 3: Multi-Site / Work Locations Manager */}
          <div className="glass-panel" style={{ padding: 18 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.02rem' }}>Sites &amp; Work Locations ({(config.sites || []).length})</h3>
                <p className="text-muted" style={{ fontSize: 12, margin: '2px 0 0' }}>Working at multiple sites? Click <strong>Statutory header</strong> on each site so CLRA reports print that site&apos;s exact Principal Employer, Establishment &amp; Location.</p>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
              <input className="form-input" placeholder="New site name (e.g. Gani Solar Park)" value={siteDraft.name} onChange={(e) => setSiteDraft({ ...siteDraft, name: e.target.value })} style={{ minWidth: 220, flex: '1 1 220px', maxWidth: 320 }} />
              <select className="form-input" value={siteDraft.state} onChange={(e) => setSiteDraft({ ...siteDraft, state: e.target.value })} style={{ minWidth: 180, maxWidth: 220 }}>
                <option value="">Any state</option>
                {(INDIAN_STATES || []).map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
              <button type="button" className="btn btn-primary btn-sm" onClick={addSite}>+ Add Site</button>
            </div>
            <div style={{ overflowX: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
              <table className="data-table" style={{ width: '100%', margin: 0 }}>
                <thead><tr><th>Site</th><th>State</th><th>CLRA Header Status</th><th style={{ textAlign: 'right' }}>Actions</th></tr></thead>
                <tbody>
                  {(config.sites || []).map((s) => {
                    const hasHdr = !!(s.natureLocationOfWork || s.contractEstablishmentNameAddress || s.principalEmployerNameAddress);
                    return (
                      <tr key={s.id}>
                        <td style={{ fontWeight: 600 }}>{s.name}</td>
                        <td>{s.state || 'Any'}</td>
                        <td>
                          <span style={{
                            display: 'inline-block', fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 999,
                            background: hasHdr ? '#dcfce7' : '#fef3c7', color: hasHdr ? '#166534' : '#92400e',
                          }}>
                            {hasHdr ? '✓ Custom header set' : 'Using default header'}
                          </span>
                        </td>
                        <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSiteEdit({ ...s })}>Statutory header</button>{' '}
                          <button type="button" className="btn btn-secondary btn-sm" style={{ color: '#dc2626' }} onClick={() => removeSite(s.id)}>Remove</button>
                        </td>
                      </tr>
                    );
                  })}
                  {!(config.sites || []).length && <tr><td colSpan={4} className="text-muted" style={{ textAlign: 'center', padding: 18 }}>No sites yet — add your Head Office or project sites above.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      

      
      {siteEdit && (
        <div className="modal-overlay" onClick={() => setSiteEdit(null)}>
          <div className="modal-content" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
            <h3 className="section-title">Site statutory header — {siteEdit.name}</h3>
            <p className="text-muted" style={{ fontSize: 12 }}>Used on Form T / XVII / XIII etc. when this site is selected for download. Overrides global HR Settings for that export.</p>
            {[
              ['contractorNameAddress', 'Contractor name and address'],
              ['natureLocationOfWork', 'Nature and location of work'],
              ['contractEstablishmentNameAddress', 'Establishment where contract work is carried on'],
              ['principalEmployerNameAddress', 'Principal employer name and address'],
            ].map(([k, lab]) => (
              <div key={k} className="form-group">
                <label className="form-label">{lab}</label>
                <textarea className="form-input" rows={2} value={siteEdit[k] || ''} onChange={(e) => setSiteEdit({ ...siteEdit, [k]: e.target.value })} style={{ resize: 'vertical', minHeight: 56 }} />
              </div>
            ))}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setSiteEdit(null)}>Cancel</button>
              <button type="button" className="btn btn-primary" onClick={async () => {
                const sites = (config.sites || []).map((s) => s.id === siteEdit.id ? { ...s, ...siteEdit } : s);
                try {
                  const next = await api('/hrm/config', { method: 'POST', body: JSON.stringify({ ...config, sites }) });
                  setConfig(next);
                  setSiteEdit(null);
                  toast('Site statutory header saved', 'success');
                } catch (e) { toast(e.message, 'error'); }
              }}>Save</button>
            </div>
          </div>
        </div>
      )}

{leaveForm && (
        <div className="modal-overlay" onClick={() => setLeaveForm(null)}>
          <div className="modal-content" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
            <h3 className="section-title">Leave request</h3>
            <div className="form-group">
              <label className="form-label">Employee *</label>
              <select className="form-input" value={leaveForm.empId || ''} onChange={(e) => {
                const id = e.target.value;
                const emp = employees.find((x) => x.id === id);
                setLeaveForm({
                  ...leaveForm,
                  empId: id,
                  empName: emp?.name || '',
                  employeeCode: emp?.employeeCode || '',
                });
              }}>
                <option value="">Select</option>
                {employees.filter((e) => e.isActive !== false).map((e) => (
                  <option key={e.id} value={e.id}>{e.name} ({e.employeeCode || '—'}) · CL {e.leaveCL ?? '—'} / SL {e.leaveSL ?? '—'} / EL {e.leaveEL ?? '—'}</option>
                ))}
              </select>
            </div>
            <div className="form-group">
              <label className="form-label">Type</label>
              <select className="form-input" value={leaveForm.type || 'CL'} onChange={(e) => setLeaveForm({ ...leaveForm, type: e.target.value })}>
                <option value="CL">Casual (CL)</option>
                <option value="SL">Sick (SL)</option>
                <option value="EL">Earned (EL)</option>
              </select>
            </div>
            <div className="form-group">
              <label className="form-label">From</label>
              <input className="form-input" type="date" value={leaveForm.from || ''} onChange={(e) => setLeaveForm({ ...leaveForm, from: e.target.value })} />
            </div>
            <div className="form-group">
              <label className="form-label">To</label>
              <input className="form-input" type="date" value={leaveForm.to || ''} onChange={(e) => setLeaveForm({ ...leaveForm, to: e.target.value })} />
            </div>
            <div className="form-group">
              <label className="form-label">Days</label>
              <input className="form-input" type="number" min={0.5} step={0.5} value={leaveForm.days ?? 1} onChange={(e) => setLeaveForm({ ...leaveForm, days: e.target.value })} />
            </div>
            <div className="form-group">
              <label className="form-label">Note</label>
              <input className="form-input" value={leaveForm.note || ''} onChange={(e) => setLeaveForm({ ...leaveForm, note: e.target.value })} />
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setLeaveForm(null)}>Cancel</button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={async () => {
                if (!leaveForm.empId) { toast('Select employee', 'warning'); return; }
                setBusy(true);
                try {
                  await api('/hrm/leave', { method: 'POST', body: JSON.stringify({ ...leaveForm, days: Number(leaveForm.days) || 1 }) });
                  toast('Leave request saved', 'success');
                  setLeaveForm(null);
                  loadLeave();
                } catch (e) { toast(e.message, 'error'); }
                setBusy(false);
              }}>Submit</button>
            </div>
          </div>
        </div>
      )}

{/* Employee modal */}
      {form && (
        <div className="modal-overlay" onClick={() => setForm(null)}>
          <div className="modal-content" style={{ maxWidth: 1100, maxHeight: '90vh', overflow: 'auto' }} onClick={(e) => e.stopPropagation()}>
            <h3 className="section-title">{form.id ? 'Edit employee' : 'New employee'}</h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(140px, 1fr))', gap: '10px 12px', alignItems: 'end' }}>
              {[
                ['name', 'Full name *'], ['employeeCode', 'Emp code (auto if blank)'],
                ['fatherName', "Father's / Husband's name"], ['designation', 'Designation'],
                ['department', 'Department'], ['mobile', 'Mobile'], ['email', 'Email'],
                ['uan', 'UAN (12 digit)'], ['esicNumber', 'ESIC IP number'], ['pan', 'PAN'], ['aadhar', 'Aadhaar'],
                ['bankName', 'Bank'], ['accountNumber', 'A/c number'], ['ifsc', 'IFSC'],
                ['basic', 'Basic (₹/month)', 'number'], ['hra', 'HRA', 'number'], ['da', 'DA', 'number'], ['allowances', 'Other allowances', 'number'],
              ].map(([key, label, type]) => (
                <div key={key} className="form-group">
                  <label className="form-label">{label}</label>
                  <input
                    className="form-input"
                    type={type || 'text'}
                    value={form[key] ?? ''}
                    onChange={(e) => setForm({ ...form, [key]: type === 'number' ? e.target.value : e.target.value })}
                  />
                </div>
              ))}
              <div className="form-group">
                <label className="form-label">Gender</label>
                <select className="form-input" value={form.gender || ''} onChange={(e) => setForm({ ...form, gender: e.target.value })}>
                  <option value="">—</option>
                  {GENDERS.map((g) => <option key={g} value={g}>{g}</option>)}
                </select>
              </div>
              <div className="form-group">
                <label className="form-label">Date of birth</label>
                <input className="form-input" type="date" value={form.dob || ''} onChange={(e) => setForm({ ...form, dob: e.target.value })} />
              </div>
              <div className="form-group">
                <label className="form-label">Date of joining</label>
                <input className="form-input" type="date" value={form.doj || ''} onChange={(e) => setForm({ ...form, doj: e.target.value })} />
              </div>
              <div className="form-group">
                <label className="form-label">State *</label>
                <select
                  className="form-input"
                  value={form.state || ''}
                  onChange={(e) => {
                    const next = applyMinWageFromMaster({ ...form, state: e.target.value, site: '', siteId: '' });
                    setForm(next);
                  }}
                >
                  <option value="">Select state</option>
                  {(INDIAN_STATES || []).map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
              <div className="form-group">
                <label className="form-label">Site / location</label>
                <select
                  className="form-input"
                  value={form.siteId || ''}
                  onChange={(e) => {
                    const id = e.target.value;
                    const s = (config.sites || []).find((x) => x.id === id);
                    setForm({ ...form, siteId: id, site: s?.name || form.site || '' });
                  }}
                >
                  <option value="">— Select site —</option>
                  {sitesForState.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}{s.state ? ` (${s.state})` : ''}</option>
                  ))}
                </select>
                <input
                  className="form-input"
                  style={{ marginTop: 6 }}
                  placeholder="Or type site / location"
                  value={form.site || ''}
                  onChange={(e) => setForm({ ...form, site: e.target.value })}
                />
              </div>
              <div className="form-group">
                <label className="form-label">Skill category</label>
                <select className="form-input" value={form.skillCategory || 'Unskilled'} onChange={(e) => setForm(applyMinWageFromMaster({ ...form, skillCategory: e.target.value }))}>
                  {SKILL_CATS.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
              {form._minWageNote ? (
                <div style={{ gridColumn: '1 / -1', fontSize: 12, color: 'var(--primary, #1e40af)', background: 'var(--surface-2, #f1f5f9)', padding: '6px 10px', borderRadius: 6 }}>
                  {form._minWageNote}
                </div>
              ) : null}

            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginTop: 12 }}>
              <div className="form-group"><label className="form-label">Leave CL balance</label>
                <input className="form-input" type="number" value={form.leaveCL ?? 12} onChange={(e) => setForm({ ...form, leaveCL: e.target.value })} /></div>
              <div className="form-group"><label className="form-label">Leave SL balance</label>
                <input className="form-input" type="number" value={form.leaveSL ?? 6} onChange={(e) => setForm({ ...form, leaveSL: e.target.value })} /></div>
              <div className="form-group"><label className="form-label">Leave EL balance</label>
                <input className="form-input" type="number" value={form.leaveEL ?? 15} onChange={(e) => setForm({ ...form, leaveEL: e.target.value })} /></div>
            </div>
            <div style={{ display: 'flex', gap: 16, marginTop: 12, flexWrap: 'wrap' }}>
              <label><input type="checkbox" checked={!!form.pfApplicable} onChange={(e) => setForm({ ...form, pfApplicable: e.target.checked })} /> PF applicable</label>
              <label><input type="checkbox" checked={!!form.esiApplicable} onChange={(e) => setForm({ ...form, esiApplicable: e.target.checked })} /> ESI applicable</label>
              <label><input type="checkbox" checked={form.isActive !== false} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} /> Active</label>
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 16, justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setForm(null)}>Cancel</button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={saveEmp}>{busy ? 'Saving…' : 'Save employee'}</button>
            </div>
          </div>
        </div>
      )}

      {/* Min wage modal (in-app, not browser prompt) */}
      {mwForm && (
        <div className="modal-overlay" onClick={() => setMwForm(null)}>
          <div className="modal-content" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()}>
            <h3 className="section-title">{mwForm.id ? 'Edit min wage' : 'Add min wage'}</h3>
            <div className="form-group">
              <label className="form-label">State *</label>
              <select className="form-input" value={mwForm.state || ''} onChange={(e) => setMwForm({ ...mwForm, state: e.target.value })}>
                <option value="">Select state</option>
                {(INDIAN_STATES || []).map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
            <div className="form-group">
              <label className="form-label">Skill category</label>
              <select className="form-input" value={mwForm.skillCategory || 'Unskilled'} onChange={(e) => setMwForm({ ...mwForm, skillCategory: e.target.value })}>
                {SKILL_CATS.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
            <div className="form-group">
              <label className="form-label">Basic per day (₹)</label>
              <input className="form-input" type="number" value={mwForm.basicPerDay ?? ''} onChange={(e) => setMwForm({ ...mwForm, basicPerDay: e.target.value })} />
            </div>
            <div className="form-group">
              <label className="form-label">DA component (₹)</label>
              <input className="form-input" type="number" value={mwForm.daComponent ?? ''} onChange={(e) => setMwForm({ ...mwForm, daComponent: e.target.value })} />
            </div>
            <div className="form-group">
              <label className="form-label">Effective from</label>
              <input className="form-input" type="date" value={mwForm.effectiveFrom || ''} onChange={(e) => setMwForm({ ...mwForm, effectiveFrom: e.target.value })} />
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setMwForm(null)}>Cancel</button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={saveMinWage}>Save</button>
            </div>
          </div>
        </div>
      )}
      {/* EPFO Arrear / Supplementary ECR Generator */}
      {arrearModal && (
        <div className="modal-overlay" onClick={() => setArrearModal(null)}>
          <div className="modal-content" style={{ maxWidth: 820 }} onClick={(e) => e.stopPropagation()}>
            <h3 className="section-title" style={{ marginBottom: 4 }}>EPFO Arrear / Supplementary ECR — {MONTH_NAMES[month - 1]} {year}</h3>
            <p className="text-muted" style={{ fontSize: 12, margin: '0 0 12px' }}>
              Enter only the <strong>additional (difference) wages</strong> for employees missed or under-reported after monthly PF payment.
              Shares auto-calculate at <strong>EE 12%</strong>, <strong>EPS 8.33%</strong> (max ₹1,250 on ₹15,000 cap), and <strong>ER diff</strong>.
              For <em>excess</em> payment reductions, EPFO requires a revised statement/refund application on the Unified Portal.
            </p>
            <div style={{ overflowX: 'auto', maxHeight: 340, border: '1px solid var(--border)', borderRadius: 8 }}>
              <table className="data-table" style={{ width: '100%', margin: 0, fontSize: 12 }}>
                <thead>
                  <tr>
                    <th>UAN</th><th>Name</th><th className="text-end">Diff Gross</th>
                    <th className="text-end">Diff PF Wages</th><th className="text-end">EE (12%)</th>
                    <th className="text-end">EPS (8.33%)</th><th className="text-end">ER Diff</th><th>NCP</th><th></th>
                  </tr>
                </thead>
                <tbody>
                  {arrearModal.rows.map((r, i) => {
                    const pfW = Math.max(0, Math.round(Number(r.diffPfWages) || 0));
                    const capW = Math.min(pfW, Number(config.pfCap || 15000));
                    const ee = Math.round(pfW * 0.12);
                    const eps = Math.round(capW * 0.0833);
                    const er = Math.max(0, ee - eps);
                    return (
                      <tr key={r.empId || i}>
                        <td><input className="form-input" style={{ width: 120, padding: '3px 6px', fontSize: 12 }} value={r.uan} placeholder="12-digit UAN" onChange={(e) => { const next = [...arrearModal.rows]; next[i] = { ...r, uan: e.target.value }; setArrearModal({ rows: next }); }} /></td>
                        <td><input className="form-input" style={{ width: 145, padding: '3px 6px', fontSize: 12 }} value={r.name} placeholder="Member name" onChange={(e) => { const next = [...arrearModal.rows]; next[i] = { ...r, name: e.target.value }; setArrearModal({ rows: next }); }} /></td>
                        <td><input type="number" min={0} className="form-input" style={{ width: 80, padding: '3px 6px', fontSize: 12, textAlign: 'right' }} value={r.diffGross} onChange={(e) => { const next = [...arrearModal.rows]; next[i] = { ...r, diffGross: e.target.value }; setArrearModal({ rows: next }); }} /></td>
                        <td><input type="number" min={0} className="form-input" style={{ width: 86, padding: '3px 6px', fontSize: 12, textAlign: 'right' }} value={r.diffPfWages} onChange={(e) => { const next = [...arrearModal.rows]; next[i] = { ...r, diffPfWages: e.target.value }; setArrearModal({ rows: next }); }} /></td>
                        <td className="text-end" style={{ fontWeight: 600 }}>{ee}</td>
                        <td className="text-end">{eps}</td>
                        <td className="text-end">{er}</td>
                        <td><input type="number" min={0} className="form-input" style={{ width: 52, padding: '3px 5px', fontSize: 12, textAlign: 'center' }} value={r.ncp} onChange={(e) => { const next = [...arrearModal.rows]; next[i] = { ...r, ncp: e.target.value }; setArrearModal({ rows: next }); }} /></td>
                        <td><button type="button" className="btn btn-secondary btn-sm" style={{ padding: '2px 6px', color: '#dc2626' }} onClick={() => setArrearModal({ rows: arrearModal.rows.filter((_, idx) => idx !== i) })}>×</button></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 12, flexWrap: 'wrap', gap: 8 }}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setArrearModal({ rows: [...arrearModal.rows, { empId: 'row_' + Date.now(), uan: '', name: '', diffGross: 0, diffPfWages: 0, ncp: 0 }] })}>+ Add row</button>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn btn-secondary" onClick={() => setArrearModal(null)}>Cancel</button>
                <button type="button" className="btn btn-primary" onClick={() => {
                  const valid = arrearModal.rows.filter(r => Number(r.diffPfWages) > 0);
                  if (!valid.length) { toast('Enter Diff PF Wages > 0 for at least one member', 'warning'); return; }
                  const lines = valid.map(r => {
                    const gross = Math.max(0, Math.round(Number(r.diffGross) || Number(r.diffPfWages) || 0));
                    const pfW = Math.max(0, Math.round(Number(r.diffPfWages) || 0));
                    const epsW = Math.min(pfW, Number(config.pfCap || 15000));
                    const ee = Math.round(pfW * 0.12);
                    const eps = Math.round(epsW * 0.0833);
                    const er = Math.max(0, ee - eps);
                    const ncp = Math.max(0, Math.round(Number(r.ncp) || 0));
                    return [String(r.uan || '').trim(), String(r.name || '').trim(), gross, pfW, epsW, epsW, ee, eps, er, ncp, 0].join('#~#');
                  });
                  const blob = new Blob([lines.join('\r\n')], { type: 'text/plain;charset=utf-8' });
                  const u = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = u;
                  a.download = `EPFO_Arrear_ECR_${String(month).padStart(2, '0')}_${year}.txt`;
                  document.body.appendChild(a); a.click(); a.remove();
                  setTimeout(() => URL.revokeObjectURL(u), 3000);
                  toast(`Downloaded EPFO Arrear ECR (${valid.length} member(s))`, 'success');
                  setArrearModal(null);
                }}>Download Arrear ECR (.txt)</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
