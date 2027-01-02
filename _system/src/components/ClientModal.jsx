import { useState, useEffect } from 'react';
import { X, Plus, Trash2, ClipboardPaste } from 'lucide-react';
import { getCountryConfig, isValidIndianGSTIN, getStateCode, getStatesForCountry, validateTaxId, detectCountryFromBrowser, getCountriesForRegion, PAPER_SIZES } from '../utils';
import { decodeIndianGSTIN, normalizeGstinInput } from '../utils/gstinDecode';
import { getRegionMode } from '../store';
import { toast } from './Toast';

/** Site line: "Name" or "Name | GSTIN" or "Name | GSTIN | address" */
function parseSiteLine(line) {
  const raw = String(line || '').trim();
  if (!raw) return null;
  if (raw.includes('|')) {
    const parts = raw.split('|').map(p => p.trim());
    const name = parts[0] || '';
    if (!name) return null;
    return {
      name,
      gstin: (parts[1] || '').toUpperCase(),
      address: parts.slice(2).join(' | ').trim(),
    };
  }
  return { name: raw, gstin: '', address: '' };
}
function formatSiteLine(s) {
  if (s == null || s === '') return '';
  if (typeof s === 'string') return s;
  const name = s.name || s.site || '';
  const gstin = s.gstin ? String(s.gstin).toUpperCase() : '';
  const address = s.address || '';
  if (address) return `${name} | ${gstin} | ${address}`;
  if (gstin) return `${name} | ${gstin}`;
  return name;
}
function normalizeSites(arr) {
  if (!Array.isArray(arr)) return [{ name: 'Main Site', gstin: '', address: '' }];
  return arr.map(s => (typeof s === 'string' ? parseSiteLine(s) : {
    name: String(s?.name || s?.site || '').trim(),
    gstin: String(s?.gstin || '').trim().toUpperCase(),
    address: String(s?.address || '').trim(),
  })).filter(s => s && s.name);
}

export default function ClientModal({ lockedFields = false, show, onClose, onSave, client, isEditing, defaultCountry, existingClients = [] }) {
  // Country defaults: explicit prop (active business profile) → browser locale → 'India'.
  const fallbackCountry = defaultCountry || detectCountryFromBrowser();
  const emptyForm = {
    name: '', parentGroup: '', address: '', city: '', pin: '', state: '', gstin: '', email: '', phone: '', sites: [{ name: 'Main Site', gstin: '', address: '' }], site: 'Main Site', serviceType: '', creditLimit: '', paymentTerms: 'Net 30', tdsSection: '194C', pan: '', msme: '',
    country: fallbackCountry, isSEZ: false,
    preferredPaperSize: '',
    preferredCurrency: '',
    autoPrint: false,
  };
  const [form, setForm] = useState({ ...emptyForm });
  const [taxIdWarning, setTaxIdWarning] = useState('');
  const [siteSearch, setSiteSearch] = useState('');
  const [showBulkSites, setShowBulkSites] = useState(false);
  const [bulkSitesText, setBulkSitesText] = useState('');

  useEffect(() => {
    if (show && client) {
      setForm({
        name: client.name || '', parentGroup: client.parentGroup || '', address: client.address || '', city: client.city || '',
        pin: client.pin || '', state: client.state || '', gstin: client.gstin || '', sites: normalizeSites(client.sites || (client.site ? [client.site] : ['Main Site'])), site: client.site || (normalizeSites(client.sites || [])[0]?.name) || 'Main Site', serviceType: client.serviceType || '', creditLimit: client.creditLimit || '', paymentTerms: client.paymentTerms || 'Net 30', tdsSection: client.tdsSection || '194C', pan: client.pan || '', msme: client.msme || '',
        email: client.email || '', phone: client.phone || '', country: client.country || fallbackCountry,
        isSEZ: !!client.isSEZ,
        preferredPaperSize: client.preferredPaperSize || '',
        preferredCurrency: client.preferredCurrency || '',
        autoPrint: !!client.autoPrint,
      });
      setTaxIdWarning('');
      setSiteSearch('');
      setShowBulkSites(false);
      setBulkSitesText('');
    } else if (show) {
      setForm({ ...emptyForm, country: fallbackCountry });
      setTaxIdWarning('');
      setSiteSearch('');
      setShowBulkSites(false);
      setBulkSitesText('');
    }
  }, [show, client]);

  if (!show) return null;

  const cc = getCountryConfig(form.country);
  const stateOptions = getStatesForCountry(form.country);

  const isIndiaClient = !form.country || form.country === 'India' || String(form.country).toUpperCase() === 'IN';
  const normalizedFormGstin = isIndiaClient
    ? normalizeGstinInput(form.gstin, { maxLen: 20 })
    : String(form.gstin || '').trim().toUpperCase();
  const decodedGstin = isIndiaClient ? decodeIndianGSTIN(form.gstin) : null;

  const duplicateGstinClient = normalizedFormGstin
    ? (existingClients || []).find((c) => {
        if (!c) return false;
        if (isEditing && client?.id && String(c.id || '') === String(client.id)) return false;
        if (c.isVendor || c.type === 'vendor' || c.partyType === 'vendor') return false;
        return normalizeGstinInput(c.gstin, { maxLen: 20 }) === normalizedFormGstin;
      })
    : null;

  const matchingVendorByGstin = (!duplicateGstinClient && isIndiaClient && normalizedFormGstin.length === 15)
    ? (existingClients || []).find((c) => {
        if (!c) return false;
        if (!(c.isVendor || c.type === 'vendor' || c.partyType === 'vendor')) return false;
        return normalizeGstinInput(c.gstin, { maxLen: 20 }) === normalizedFormGstin;
      })
    : null;

  const applyGstinInput = (rawValue) => {
    if (isIndiaClient) {
      const cleaned = normalizeGstinInput(rawValue, { maxLen: 15 });
      const info = decodeIndianGSTIN(cleaned);
      setForm(prev => ({
        ...prev,
        gstin: cleaned,
        country: prev.country || 'India',
        ...(info.stateName ? { state: info.stateName } : {}),
        ...(info.pan ? { pan: info.pan } : {}),
      }));
    } else {
      setForm(prev => ({ ...prev, gstin: String(rawValue || '').toUpperCase().trim() }));
    }
    if (taxIdWarning) setTaxIdWarning('');
  };

  const fillFromVendorMatch = (v) => {
    if (!v) return;
    const info = decodeIndianGSTIN(v.gstin || form.gstin);
    setForm(prev => ({
      ...prev,
      name: prev.name || v.name || '',
      parentGroup: prev.parentGroup || v.parentGroup || '',
      address: prev.address || v.address || '',
      city: prev.city || v.city || '',
      pin: prev.pin || v.pin || '',
      state: prev.state || v.state || info.stateName || '',
      pan: prev.pan || v.pan || info.pan || '',
      phone: prev.phone || v.phone || '',
      email: prev.email || v.email || '',
      msme: prev.msme || v.msme || '',
    }));
    toast(`Filled details from saved vendor: ${v.name || 'Vendor'}`, 'success', 2600);
  };

  const handleTaxIdBlur = () => {
    const result = validateTaxId(form.country, form.gstin);
    setTaxIdWarning(result.ok ? '' : result.message);
  };

  const handleSave = () => {
    if (!form.name.trim()) return;
    const payload = { ...form, sites: normalizeSites(form.sites) };
    payload.site = payload.sites[0]?.name || payload.site || 'Main Site';
    if (lockedFields && client) {
      // Guardian: identity fields cannot change when invoices exist
      payload.name = client.name != null && client.name !== '' ? client.name : payload.name;
      payload.gstin = client.gstin != null && client.gstin !== '' ? client.gstin : payload.gstin;
      payload.state = client.state != null && client.state !== '' ? client.state : payload.state;
    }
    const cleanGstin = String(payload.gstin || '').trim().toUpperCase();
    if (cleanGstin) {
      payload.gstin = cleanGstin;
      const dup = (existingClients || []).find((c) => {
        if (!c) return false;
        if (isEditing && client?.id && String(c.id || '') === String(client.id)) return false;
        if (c.isVendor || c.type === 'vendor' || c.partyType === 'vendor') return false;
        return String(c.gstin || '').trim().toUpperCase() === cleanGstin;
      });
      if (dup) {
        toast(`Client with GSTIN ${cleanGstin} already exists (${dup.name || 'existing client'}). Duplicate GSTIN is not allowed.`, 'error', 5500);
        return;
      }
    }
    if ((payload.country === 'India' || !payload.country) && payload.gstin && String(payload.gstin).trim()) {
      const v = isValidIndianGSTIN(payload.gstin);
      if (!v.valid) {
        toast(v.message || 'Invalid GSTIN', 'error', 4500);
        return;
      }
      const codeFromGstin = String(payload.gstin).trim().toUpperCase().slice(0, 2);
      const codeFromState = getStateCode(payload.state);
      if (codeFromState && codeFromGstin && String(codeFromState).padStart(2, '0') !== String(codeFromGstin).padStart(2, '0')) {
        toast(`GSTIN state code ${codeFromGstin} does not match state "${payload.state}" (expected ${codeFromState}).`, 'error', 5500);
        return;
      }
    }
    onSave(payload);
  };


  const cell = { marginBottom: 0 };
  const grid3 = { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '0.65rem', marginBottom: '0.65rem' };
  const grid4 = { display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '0.65rem', marginBottom: '0.65rem' };
  const grid2 = { display: 'grid', gridTemplateColumns: '1.4fr 1fr', gap: '0.65rem', marginBottom: '0.65rem' };
  const full = { marginBottom: '0.65rem' };

  return (
    <div className="modal-overlay">
      <div className="modal-content" style={{ maxWidth: '900px', width: '96vw' }}>
        <div className="flex justify-between items-center mb-4">
          <h3 className="section-title" style={{ margin: 0 }}>{isEditing ? 'Edit Client' : 'Add New Client'}</h3>
          <button type="button" className="icon-btn" onClick={onClose} title="Close"><X size={18} /></button>
        </div>
        {lockedFields && (
          <p className="identity-lock-banner" style={{ fontSize: '0.8rem', color: '#b45309', background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 8, padding: '0.5rem 0.75rem', margin: '0 0 0.75rem' }}>
            Name, GSTIN and State are locked — this client has invoices. Phone, email and notes can still be updated.
          </p>
        )}

        {/* Row 1: Name + Parent Group */}
        <div style={grid2}>
          <div className="form-group" style={cell}>
            <label className="form-label">Client / Business Name *</label>
            <input type="text" className="form-input" value={form.name} readOnly={!!lockedFields} disabled={!!lockedFields}
              onChange={e => setForm(prev => ({ ...prev, name: e.target.value }))} placeholder="e.g. Adani Power Ltd — AP" />
          </div>
          <div className="form-group" style={cell}>
            <label className="form-label">Parent Group (optional — roll up multiple state GSTINs)</label>
            <input type="text" className="form-input" value={form.parentGroup || ''}
              onChange={e => setForm(prev => ({ ...prev, parentGroup: e.target.value }))} placeholder="e.g. Adani Group" />
          </div>
        </div>

        {/* Sites Manager (supports 1 to 50+ plant sites under the same GSTIN) */}
        <div className="form-group" style={{ ...full, padding: '0.6rem 0.7rem', border: '1px solid var(--border)', borderRadius: 10, background: 'var(--bg-secondary, rgba(148,163,184,0.06))' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
            <label className="form-label" style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              Sites / Branches
              <span style={{ fontSize: 11, fontWeight: 700, padding: '1px 7px', borderRadius: 999, background: 'var(--primary, #2563eb)', color: '#fff' }}>
                {(form.sites || []).length}
              </span>
            </label>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
              {(form.sites || []).length >= 6 && (
                <input
                  type="text"
                  className="form-input"
                  style={{ height: 28, width: 150, fontSize: 12, padding: '2px 8px' }}
                  placeholder="Filter sites…"
                  value={siteSearch}
                  onChange={e => setSiteSearch(e.target.value)}
                />
              )}
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ height: 28, padding: '0 8px', fontSize: 11.5, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                onClick={() => {
                  if (!showBulkSites) {
                    setBulkSitesText((form.sites || []).map(formatSiteLine).join('\n'));
                  }
                  setShowBulkSites(v => !v);
                }}
              >
                <ClipboardPaste size={12} /> {showBulkSites ? 'Row view' : 'Bulk paste'}
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ height: 28, padding: '0 9px', fontSize: 11.5, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                onClick={() => {
                  setShowBulkSites(false);
                  setSiteSearch('');
                  setForm(prev => ({
                    ...prev,
                    sites: [...(prev.sites || []), { name: '', gstin: '', address: '' }],
                  }));
                }}
              >
                <Plus size={12} /> Add site
              </button>
            </div>
          </div>

          {showBulkSites ? (
            <div>
              <textarea
                className="form-input"
                rows={5}
                value={bulkSitesText}
                onChange={e => setBulkSitesText(e.target.value)}
                style={{ fontSize: 12, fontFamily: 'monospace' }}
                placeholder={"One site per line:\nRajampet (Kamareddy) | | Rajampet Mandal, Kamareddy District, Telangana, 503102\nShankapoor (Medak) | 36AAHCP3160C1ZQ | Shankapoor Village, Medak, 502248"}
              />
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  Format: <code>Site Name | GSTIN (optional) | Full Billing Address</code>
                </span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ height: 26, fontSize: 11.5 }}
                    onClick={() => {
                      const parsed = bulkSitesText.split('\n').map(parseSiteLine).filter(Boolean);
                      if (!parsed.length) { toast('No valid site lines found', 'warning'); return; }
                      setForm(prev => {
                        const existing = new Set((prev.sites || []).map(s => String(s?.name || '').trim().toLowerCase()).filter(Boolean));
                        const merged = [...(prev.sites || []).filter(s => s?.name), ...parsed.filter(s => !existing.has(s.name.toLowerCase()))];
                        return { ...prev, sites: merged, site: merged[0]?.name || prev.site };
                      });
                      setShowBulkSites(false);
                      toast(`Appended up to ${parsed.length} site(s)`, 'success');
                    }}
                  >
                    Append
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    style={{ height: 26, fontSize: 11.5 }}
                    onClick={() => {
                      const parsed = bulkSitesText.split('\n').map(parseSiteLine).filter(Boolean);
                      if (!parsed.length) { toast('No valid site lines found', 'warning'); return; }
                      setForm(prev => ({ ...prev, sites: parsed, site: parsed[0]?.name || prev.site }));
                      setShowBulkSites(false);
                      toast(`Loaded ${parsed.length} site(s)`, 'success');
                    }}
                  >
                    Replace all
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div style={{ maxHeight: 230, overflowY: 'auto', display: 'grid', gap: 6, paddingRight: 2 }}>
              {(form.sites || []).length === 0 && (
                <div style={{ fontSize: 12, color: 'var(--text-muted)', padding: '6px 2px' }}>No sites added — click "+ Add site" or "Bulk paste".</div>
              )}
              {(form.sites || []).map((s, idx) => {
                const sq = siteSearch.trim().toLowerCase();
                if (sq && ![s?.name, s?.gstin, s?.address].some(v => String(v || '').toLowerCase().includes(sq))) return null;
                return (
                  <div key={idx} style={{ display: 'grid', gridTemplateColumns: 'minmax(115px, 1.1fr) minmax(130px, 1.1fr) minmax(170px, 2fr) 28px', gap: 6, alignItems: 'center' }}>
                    <input
                      type="text"
                      className="form-input"
                      style={{ height: 30, fontSize: 12, padding: '3px 8px' }}
                      placeholder="Site name *"
                      value={s?.name || ''}
                      onChange={e => {
                        const val = e.target.value;
                        setForm(prev => {
                          const next = [...(prev.sites || [])];
                          next[idx] = { ...(next[idx] || { gstin: '', address: '' }), name: val };
                          return { ...prev, sites: next, site: idx === 0 ? val : prev.site };
                        });
                      }}
                    />
                    <input
                      type="text"
                      className="form-input"
                      style={{ height: 30, fontSize: 12, padding: '3px 8px', textTransform: 'uppercase' }}
                      placeholder="GSTIN (blank = main)"
                      value={s?.gstin || ''}
                      onChange={e => {
                        const val = e.target.value.toUpperCase();
                        setForm(prev => {
                          const next = [...(prev.sites || [])];
                          next[idx] = { ...(next[idx] || { name: '', address: '' }), gstin: val };
                          return { ...prev, sites: next };
                        });
                      }}
                    />
                    <input
                      type="text"
                      className="form-input"
                      style={{ height: 30, fontSize: 12, padding: '3px 8px' }}
                      placeholder="Full billing address (prints on invoice)"
                      value={s?.address || ''}
                      onChange={e => {
                        const val = e.target.value;
                        setForm(prev => {
                          const next = [...(prev.sites || [])];
                          next[idx] = { ...(next[idx] || { name: '', gstin: '' }), address: val };
                          return { ...prev, sites: next };
                        });
                      }}
                    />
                    <button
                      type="button"
                      className="icon-btn"
                      title="Remove site"
                      style={{ width: 28, height: 28, padding: 0, color: '#dc2626' }}
                      onClick={() => {
                        setForm(prev => {
                          const next = (prev.sites || []).filter((_, i) => i !== idx);
                          return { ...prev, sites: next, site: next[0]?.name || '' };
                        });
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Row 2: Address full */}
        <div className="form-group" style={full}>
          <label className="form-label">Address</label>
          <input type="text" className="form-input" value={form.address}
            onChange={e => setForm(prev => ({ ...prev, address: e.target.value }))}
            placeholder="Street address, locality" />
        </div>

        {/* Row 3: Country | City | PIN | State */}
        <div style={grid4}>
          <div className="form-group" style={cell}>
            <label className="form-label">Country</label>
            <select className="form-input" value={form.country}
              onChange={e => setForm(prev => ({ ...prev, country: e.target.value, state: '' }))}>
              {(() => {
                const visible = getCountriesForRegion(getRegionMode());
                const out = [];
                if (form.country && !visible.some(c => c.name === form.country)) {
                  out.push(<option key={form.country} value={form.country}>{form.country}</option>);
                }
                return out.concat(visible.map(c => <option key={c.code} value={c.name}>{c.name}</option>));
              })()}
            </select>
          </div>
          <div className="form-group" style={cell}>
            <label className="form-label">City</label>
            <input type="text" className="form-input" value={form.city}
              onChange={e => setForm(prev => ({ ...prev, city: e.target.value }))} placeholder="e.g. Mumbai" />
          </div>
          <div className="form-group" style={cell}>
            <label className="form-label">{cc.postalLabel}</label>
            <input type="text" className="form-input" value={form.pin}
              onChange={e => setForm(prev => ({ ...prev, pin: e.target.value }))} placeholder={cc.postalLabel} />
          </div>
          <div className="form-group" style={cell}>
            <label className="form-label">{cc.stateLabel}</label>
            {stateOptions.length > 0 ? (
              <select className="form-input" value={form.state} disabled={!!lockedFields}
                onChange={e => setForm(prev => ({ ...prev, state: e.target.value }))}>
                <option value="">Select {cc.stateLabel}</option>
                {stateOptions.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            ) : (
              <input type="text" className="form-input" value={form.state}
                onChange={e => setForm(prev => ({ ...prev, state: e.target.value }))} placeholder={cc.stateLabel} />
            )}
          </div>
        </div>

        {/* Row 4: GSTIN | PAN | MSME / Udyam */}
        <div style={grid3}>
          <div className="form-group" style={cell}>
            <label className="form-label">{cc.taxIdLabel}</label>
            <input type="text" className="form-input"
              style={
                duplicateGstinClient || (decodedGstin && decodedGstin.length === 15 && !decodedGstin.valid)
                  ? { borderColor: '#dc2626' }
                  : decodedGstin?.valid
                    ? { borderColor: '#059669' }
                    : (taxIdWarning ? { borderColor: '#f59e0b' } : undefined)
              }
              value={form.gstin} disabled={!!lockedFields} readOnly={!!lockedFields}
              onChange={e => applyGstinInput(e.target.value)}
              onPaste={e => {
                if (!isIndiaClient || lockedFields) return;
                const pasted = e.clipboardData?.getData('text');
                if (pasted) {
                  e.preventDefault();
                  const cleaned = normalizeGstinInput(pasted, { maxLen: 15 });
                  applyGstinInput(cleaned);
                  const info = decodeIndianGSTIN(cleaned);
                  if (info.valid) {
                    toast(`Decoded GSTIN · ${info.stateName || info.stateCode} · PAN: ${info.pan}${info.entityType ? ` (${info.entityType})` : ''}`, 'success', 3000);
                  } else if (info.length === 15 && info.error) {
                    toast(info.error, 'warning', 4000);
                  }
                }
              }}
              onBlur={handleTaxIdBlur}
              placeholder={isIndiaClient ? 'Paste 15-char GSTIN — auto-fills State & PAN' : cc.taxIdPlaceholder}
              maxLength={isIndiaClient ? 20 : 20} />
            {duplicateGstinClient && (
              <small style={{ color: '#dc2626', fontSize: '0.72rem', fontWeight: 600, display: 'block', marginTop: '0.2rem' }}>
                ⛔ Client already exists with this GSTIN: {duplicateGstinClient.name}
              </small>
            )}
            {!duplicateGstinClient && isIndiaClient && decodedGstin && decodedGstin.length >= 2 && (
              <small style={{
                color: decodedGstin.valid ? '#047857' : decodedGstin.length === 15 ? '#dc2626' : '#64748b',
                fontSize: '0.7rem', lineHeight: 1.35, display: 'block', marginTop: '0.22rem',
              }}>
                {decodedGstin.valid ? (
                  <>
                    ✓ {decodedGstin.stateName || `Code ${decodedGstin.stateCode}`} ({decodedGstin.stateCode})
                    {decodedGstin.pan ? <> · PAN: <strong>{decodedGstin.pan}</strong></> : null}
                    {decodedGstin.entityType ? ` · ${decodedGstin.entityType}` : ''}
                    {decodedGstin.regNumber ? ` · Reg #${decodedGstin.regNumber}` : ''}
                  </>
                ) : decodedGstin.length === 15 ? (
                  <>
                    ⚠ {decodedGstin.error}
                    {decodedGstin.stateName ? ` (${decodedGstin.stateName})` : ''}
                    {decodedGstin.pan ? <> · PAN: <strong>{decodedGstin.pan}</strong></> : null}
                  </>
                ) : (
                  <>
                    {decodedGstin.stateName ? `${decodedGstin.stateName} (${decodedGstin.stateCode}) · ` : ''}
                    {decodedGstin.pan ? `PAN: ${decodedGstin.pan} · ` : ''}
                    {decodedGstin.length}/15 chars
                  </>
                )}
              </small>
            )}
            {matchingVendorByGstin && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => fillFromVendorMatch(matchingVendorByGstin)}
                style={{ marginTop: '0.3rem', padding: '0.2rem 0.5rem', fontSize: '0.7rem' }}
              >
                Fill details from saved vendor: {matchingVendorByGstin.name}
              </button>
            )}
            {!duplicateGstinClient && (!isIndiaClient || !decodedGstin || decodedGstin.length < 2) && taxIdWarning && (
              <small style={{ color: '#d97706', fontSize: '0.7rem', display: 'block', marginTop: '0.2rem' }}>⚠ {taxIdWarning}</small>
            )}
            {!duplicateGstinClient && isIndiaClient && decodedGstin?.valid && !form.name.trim() && (
              <small style={{ color: '#64748b', fontSize: '0.67rem', display: 'block', marginTop: '0.15rem' }}>
                Legal name &amp; address require GST portal (CAPTCHA) — enter once to save.
              </small>
            )}
          </div>
          <div className="form-group" style={cell}>
            <label className="form-label">PAN {decodedGstin?.pan ? '(auto from GSTIN)' : '(optional)'}</label>
            <input type="text" className="form-input" value={form.pan || ''} maxLength={10}
              onChange={e => setForm(prev => ({ ...prev, pan: e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, '') }))}
              placeholder="ABCDE1234F" />
          </div>
          <div className="form-group" style={cell}>
            <label className="form-label">MSME / Udyam (optional)</label>
            <input type="text" className="form-input" value={form.msme || ''}
              onChange={e => setForm(prev => ({ ...prev, msme: e.target.value.toUpperCase() }))}
              placeholder="UDYAM-XX-00-0000000" />
          </div>
        </div>

        {/* Row 5: Credit Limit | Phone | Email */}
        <div style={grid3}>
          <div className="form-group" style={cell}>
            <label className="form-label">Credit Limit (₹)</label>
            <input type="number" className="form-input" value={form.creditLimit || ''}
              onChange={e => setForm(prev => ({ ...prev, creditLimit: e.target.value }))}
              placeholder="Optional" min="0" step="1" />
          </div>
          <div className="form-group" style={cell}>
            <label className="form-label">Phone</label>
            <input type="tel" className="form-input" value={form.phone}
              onChange={e => setForm(prev => ({ ...prev, phone: e.target.value }))}
              placeholder="+91 98765 43210" />
          </div>
          <div className="form-group" style={cell}>
            <label className="form-label">Email</label>
            <input type="email" className="form-input" value={form.email}
              onChange={e => setForm(prev => ({ ...prev, email: e.target.value }))}
              placeholder="client@example.com" />
          </div>
        </div>

        {/* Row 6: Payment Terms | TDS | Service Type */}
        <div style={grid3}>
          <div className="form-group" style={cell}>
            <label className="form-label">Payment Terms</label>
            <select className="form-input" value={form.paymentTerms || 'Net 30'}
              onChange={e => setForm(prev => ({ ...prev, paymentTerms: e.target.value }))}>
              <option>Net 15</option><option>Net 30</option><option>Net 45</option>
              <option>50% Advance / 50% on Delivery</option><option>Due on Receipt</option>
            </select>
          </div>
          <div className="form-group" style={cell}>
            <label className="form-label">TDS Section</label>
            <select className="form-input" value={form.tdsSection || '194C'}
              onChange={e => setForm(prev => ({ ...prev, tdsSection: e.target.value }))}>
              <option value="194C">194C (~1-2%)</option>
              <option value="194J">194J (10%)</option>
              <option value="194H">194H (5%)</option>
              <option value="none">None</option>
            </select>
          </div>
          <div className="form-group" style={cell}>
            <label className="form-label">Service Type</label>
            <input type="text" className="form-input" value={form.serviceType || ''} list="service-type-list"
              onChange={e => setForm(prev => ({ ...prev, serviceType: e.target.value }))}
              placeholder="e.g. Manpower / Housekeeping / AMC" />
            <datalist id="service-type-list">
              <option value="Manpower" /><option value="Housekeeping" /><option value="Security" />
              <option value="AMC" /><option value="Consulting" /><option value="Transport" />
            </datalist>
          </div>
        </div>

        {form.country === 'India' && (
          <div className="form-group" style={full}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.85rem', cursor: 'pointer' }}>
              <input type="checkbox" checked={!!form.isSEZ}
                onChange={e => setForm(prev => ({ ...prev, isSEZ: e.target.checked }))}
                style={{ width: 16, height: 16, accentColor: 'var(--primary)' }} />
              <span><strong>SEZ unit / Developer</strong> — supplies will be charged IGST regardless of state (Section 16, IGST Act).</span>
            </label>
          </div>
        )}

        {/* Per-client print preferences */}
        <div className="form-group" style={{ paddingTop: '0.5rem', borderTop: '1px solid var(--border)', marginTop: '0.5rem' }}>
          <label className="form-label" style={{ marginBottom: 6 }}>Print preferences (optional)</label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, marginBottom: 3 }}>Preferred paper size</label>
              <select className="form-input" style={{ fontSize: '0.8rem', padding: '0.35rem' }}
                value={form.preferredPaperSize}
                onChange={e => setForm(prev => ({ ...prev, preferredPaperSize: e.target.value }))}>
                <option value="">Use app default</option>
                {Object.entries(PAPER_SIZES).map(([key, ps]) => (
                  <option key={key} value={key}>{ps.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, marginBottom: 3 }}>Preferred currency</label>
              <select className="form-input" style={{ fontSize: '0.8rem', padding: '0.35rem' }}
                value={form.preferredCurrency}
                onChange={e => setForm(prev => ({ ...prev, preferredCurrency: e.target.value }))}>
                <option value="">Use invoice default</option>
                <option value="INR">INR (₹)</option>
                <option value="USD">USD ($)</option>
                <option value="EUR">EUR (€)</option>
                <option value="GBP">GBP (£)</option>
                <option value="AED">AED (د.إ)</option>
                <option value="SGD">SGD (S$)</option>
                <option value="AUD">AUD (A$)</option>
              </select>
            </div>
            <label style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.8rem', cursor: 'pointer', marginTop: '0.2rem' }}>
              <input type="checkbox" checked={!!form.autoPrint}
                onChange={e => setForm(prev => ({ ...prev, autoPrint: e.target.checked }))}
                style={{ width: 15, height: 15, accentColor: 'var(--primary)' }} />
              <span><strong>Auto-print on save for this client</strong> — overrides global setting</span>
            </label>
          </div>
        </div>

        <div className="flex gap-2 justify-end mt-4">
          <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={handleSave} disabled={!!duplicateGstinClient}>{isEditing ? 'Update Client' : 'Save Client'}</button>
        </div>
      </div>
    </div>
  );
}
