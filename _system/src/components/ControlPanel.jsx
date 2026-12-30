import { useState, useEffect, useRef } from 'react';
import { Download, RefreshCw, Package, FolderOpen, HardDrive, StopCircle, Upload, AlertCircle, CheckCircle, Smartphone, Copy, Lock, FileArchive, RotateCw, ShieldCheck } from 'lucide-react';
import QRCode from 'qrcode';
import RestartingSplash from './RestartingSplash';
import PageHeader from './PageHeader';
import { toast } from './Toast';
import { confirmAction, promptAction } from './ConfirmModal';
import ActionProgressModal from './ActionProgressModal';
import { triggerBackup, getBackupsList, restoreBackup, logActivity } from '../store';

// Control Panel — works without HTA/_system-scripts (in-app backup/restore/move).

export default function ControlPanel() {
  const [status, setStatus] = useState(null);
  const [netInfo, setNetInfo] = useState(null);
  const [portInput, setPortInput] = useState('');
  const [selectedQrHost, setSelectedQrHost] = useState('');
  const [customQrUrl, setCustomQrUrl] = useState('');
  const [pairInfo, setPairInfo] = useState({ fingerprint: '', activePair: null, devices: [] });
  const [pairBusy, setPairBusy] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [savingPort, setSavingPort] = useState(false);
  const [restartSplash, setRestartSplash] = useState({ open: false, message: 'Starting again…', subNote: '' });
  const zipInputRef = useRef(null);
  const [busy, setBusy] = useState(null);
  const [lastResult, setLastResult] = useState(null);
  const [prog, setProg] = useState({ open: false, title: '', message: '', subNote: '', progress: 0, indeterminate: false, state: 'running' });

  const startProg = (title, message, progress = 25) => setProg({ open: true, title, message, subNote: '', progress, indeterminate: false, state: 'running' });
  const doneProg = (title, message) => setProg({ open: true, title, message, subNote: '', progress: 100, indeterminate: false, state: 'done' });
  const failProg = (title, message) => setProg({ open: true, title, message, subNote: '', progress: 100, indeterminate: false, state: 'error' });

  useEffect(() => {
    fetch('/api/control-panel/status')
      .then(r => r.json())
      .then(setStatus)
      .catch(() => setStatus({ error: 'Could not reach server' }));
    fetch('/api/control-panel/network-info')
      .then(r => r.json())
      .then(info => {
        if (info?.ok) {
          setNetInfo(info);
          setPortInput(String(info.savedPort || info.activePort || 47371));
          const initialHost = info.lanIps?.[0]?.url || info.localUrl || '';
          setSelectedQrHost(initialHost);
        }
      })
      .catch(() => {});
    fetch('/api/phone-pair/info')
      .then(r => r.json())
      .then(j => { if (j?.ok) setPairInfo({ fingerprint: j.fingerprint || '', activePair: j.activePair || null, devices: j.devices || [] }); })
      .catch(() => {});
  }, []);

  const createNewPairingQr = async () => {
    setPairBusy(true);
    try {
      const r = await fetch('/api/phone-pair/create', { method: 'POST' });
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j.error || 'Could not create pairing code');
      setPairInfo(prev => ({
        ...prev,
        fingerprint: j.fingerprint || prev.fingerprint,
        activePair: { token: j.pairToken, pairingCode: j.pairingCode, expiresAt: j.expiresAt },
      }));
      toast('One-time pairing QR generated (valid 10 min)', 'success', 2500);
    } catch (e) {
      toast(e?.message || 'Pairing QR failed', 'error');
    } finally {
      setPairBusy(false);
    }
  };

  const revokePairedDevice = async (sid, all = false) => {
    try {
      const r = await fetch('/api/phone-pair/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(all ? { all: true } : { sid }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j.error || 'Revoke failed');
      setPairInfo(prev => ({ ...prev, devices: j.devices || [], ...(all ? { activePair: null } : {}) }));
      toast(all ? 'All paired phones disconnected' : 'Device removed', 'success');
    } catch (e) {
      toast(e?.message || 'Could not remove device', 'error');
    }
  };

  const baseQrHost = (selectedQrHost === '__custom__'
    ? customQrUrl.trim()
    : (selectedQrHost || netInfo?.lanIps?.[0]?.url || netInfo?.localUrl || '')).replace(/\/+$/, '');
  const activeQrUrl = baseQrHost && pairInfo.activePair?.token
    ? `${baseQrHost}/pair?t=${encodeURIComponent(pairInfo.activePair.token)}`
    : baseQrHost;
  const pairExpiryLabel = pairInfo.activePair?.expiresAt
    ? new Date(pairInfo.activePair.expiresAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })
    : '';

  useEffect(() => {
    if (!activeQrUrl || !/^https?:\/\//i.test(activeQrUrl)) {
      setQrDataUrl('');
      return;
    }
    QRCode.toDataURL(activeQrUrl, { width: 160, margin: 1, color: { dark: '#0f172a', light: '#ffffff' } })
      .then(setQrDataUrl)
      .catch(() => {});
  }, [activeQrUrl]);

  const savePermanentPort = async () => {
    const p = parseInt(portInput, 10);
    if (!Number.isFinite(p) || p < 1024 || p > 65535) {
      toast('Enter a valid port between 1024 and 65535', 'warning');
      return;
    }
    setSavingPort(true);
    try {
      const r = await fetch('/api/control-panel/set-port', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ port: p }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j.error || 'Could not save port');
      toast(j.message || `Port ${p} saved! Restart SD Dynamics to apply.`, 'success', 6000);
      setNetInfo(prev => prev ? { ...prev, savedPort: p } : prev);
    } catch (e) {
      toast(e?.message || 'Failed to save port', 'error');
    } finally {
      setSavingPort(false);
    }
  };

  const prettyAction = (a) => ({
    backup: 'Backup', update: 'Update', restore: 'Restore', move: 'Move export',
    stop: 'Stop server', 'open-data-folder': 'Open data folder',
    'open-backups-folder': 'Open backups folder', 'export-move': 'Move export',
  })[a] || a;

  const formatSize = (bytes) => {
    if (!bytes) return '—';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  };

  const runAction = async (action, method = 'POST') => {
    setBusy(action);
    setLastResult(null);
    try {
      if (action === 'backup') {
        startProg('Creating Backup…', 'Snapshotting SQLite database & JSON files to your backup folder…', 40);
        try {
          await triggerBackup();
          try {
            await logActivity({ entityType: 'system', entityId: 'backup', action: 'create', diff: { note: 'Control Panel backup' } });
          } catch (_) {}
          setLastResult({
            action,
            ok: true,
            message: 'Snapshot saved to your configured backup folder. Use “Open Backups Folder” to view it.',
          });
          doneProg('Backup Complete', 'Today’s dated snapshot was saved safely.');
          toast('Backup completed', 'success');
          return;
        } catch (e1) {
          console.warn('[backup] in-app failed', e1);
        }
      }

      const r = await fetch(`/api/control-panel/${action}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await r.json().catch(() => ({ ok: false, error: 'Invalid response' }));
      setLastResult({ action, ...data });
      if (data.ok) {
        toast(`${prettyAction(action)} completed.`, 'success');
      } else {
        toast(`${prettyAction(action)} failed — ${data.error || 'see details below'}`, 'error');
      }
    } catch (e) {
      setLastResult({ action, ok: false, error: e.message });
      toast(`${prettyAction(action)} failed — ${e.message}`, 'error');
    } finally {
      setBusy(null);
    }
  };

  const handleRestore = async () => {
    setBusy('restore');
    setLastResult(null);
    try {
      let list = [];
      try {
        list = await getBackupsList();
      } catch (_) {}
      const dates = (Array.isArray(list) ? list : []).map((b) => b.date || b).filter(Boolean);
      const hint = dates.length
        ? `Available daily backups:\n${dates.slice(0, 12).join(', ')}${dates.length > 12 ? '…' : ''}\n\nEnter YYYY-MM-DD. (Does NOT restore from auto/ — only dated folders.)`
        : 'No dated backups listed yet. Enter a folder name YYYY-MM-DD under data/backups/ if you know it.';
      const date = await promptAction({
        title: 'Restore backup',
        message: hint,
        placeholder: dates[0] || '2026-11-27',
        defaultValue: dates[0] || '',
        confirmLabel: 'Continue',
      });
      if (date == null) return;
      const d = String(date).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) {
        toast('Enter a valid date like 2026-11-27', 'warning');
        return;
      }
      const ok = await confirmAction({
        title: 'Restore ' + d + '?',
        message: 'Current data is snapshotted first as pre-restore-*. After restore, restart the app so SQLite reloads.',
        confirmLabel: 'Restore',
        tone: 'warning',
      });
      if (!ok) return;
      startProg('Restoring Backup ' + d + '…', 'Creating safety pre-restore snapshot first…', 30);
      await restoreBackup(d);
      try {
        await logActivity({ entityType: 'system', entityId: d, action: 'update', diff: { note: 'Restore daily backup ' + d } });
      } catch (_) {}
      setLastResult({ action: 'restore', ok: true, message: 'Restored ' + d + '. Restart the app (Stop Server → Open App).' });
      doneProg('Restore Completed', 'Restored ' + d + '. Please restart SD Dynamics to reload SQLite.');
      toast('Restore completed — please restart the app', 'success');
    } catch (e) {
      failProg('Restore Failed', e.message || String(e));
      setLastResult({ action: 'restore', ok: false, error: e.message || String(e) });
      toast('Restore failed — ' + (e.message || e), 'error');
    } finally {
      setBusy(null);
    }
  };

  const handleMove = async () => {
    setBusy('move');
    setLastResult(null);
    try {
      const ok = await confirmAction({
        title: 'Export for another PC?',
        message: 'Creates a ZIP of your data (excluding backup history) on the Desktop when possible. Copy the ZIP to the new PC, install SD Dynamics, then restore or replace the data folder.',
        confirmLabel: 'Create ZIP',
        tone: 'primary',
      });
      if (!ok) return;
      startProg('Exporting Move ZIP…', 'Compressing your live data folder for transfer to another PC…', 45);
      const r = await fetch('/api/control-panel/export-move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await r.json().catch(() => ({ ok: false, error: 'Invalid response' }));
      setLastResult({ action: 'move', ...data });
      if (data.ok) {
        try {
          await logActivity({ entityType: 'system', entityId: 'move-export', action: 'create', diff: { path: data.path } });
        } catch (_) {}
        doneProg('Move ZIP Ready', data.path || 'Created successfully on your Desktop.');
        toast('Move ZIP created' + (data.path ? (': ' + data.path) : ''), 'success');
      } else {
        failProg('Export Failed', data.error || 'Could not create move ZIP');
        toast('Move export failed — ' + (data.error || 'unknown'), 'error');
      }
    } catch (e) {
      setLastResult({ action: 'move', ok: false, error: e.message });
      toast('Move export failed — ' + e.message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const launchScript = async (action, { force = false } = {}) => {
    // Upstream / premium behavior: check if already on the latest version BEFORE launching updater
    if (action === 'update' && !force) {
      setBusy('update');
      try {
        const chk = await fetch('/api/check-update').then(r => r.json()).catch(() => null);
        if (chk && !chk.error && !chk.updateAvailable) {
          setBusy(null);
          const reinstall = await confirmAction({
            title: "You're up to date!",
            message: `SD Dynamics v${chk.current} is already the latest published version${chk.latest ? ` (latest: v${chk.latest})` : ''}. No update is needed.`,
            confirmLabel: 'Reinstall Latest',
            cancelLabel: 'OK',
            tone: 'primary',
          });
          if (!reinstall) {
            setLastResult({ action: 'update', ok: true, message: `You're up to date on v${chk.current}.` });
            toast(`Up to date — v${chk.current}`, 'success');
            return;
          }
          return launchScript('update', { force: true });
        }
      } catch (_) {
        // Proceed cleanly if update check cannot reach GitHub
      }
    }

    setBusy(action);
    setLastResult(null);
    if (action === 'update') {
      // Upstream-style same-window self-update: NO closing window, NO CMD popup, NO lost PIN session!
      setRestartSplash({
        open: true,
        message: 'Downloading & installing update…',
        subNote: 'A safety backup of your books is created first. This window stays open and refreshes automatically.',
        steps: ['Check release', 'Backup data', 'Install files', 'Restart'],
        activeStep: 1,
      });
      try {
        const sr = await fetch('/api/control-panel/self-update', { method: 'POST' });
        const sdata = await sr.json().catch(() => ({ ok: false, fallbackToScript: true }));
        if (sr.ok && sdata.ok) {
          setLastResult({ action: 'update', ...sdata });
          setRestartSplash({
            open: true,
            message: sdata.version ? `Updated to v${sdata.version} — starting again…` : 'Starting again…',
            subNote: 'Your books & PIN session are kept safe. Reloading automatically in a moment.',
            steps: ['Check release', 'Backup data', 'Install files', 'Restart'],
            activeStep: 3,
          });
          setBusy(null);
          return;
        }
        if (!sdata.fallbackToScript) {
          setRestartSplash({ open: false, message: 'Starting again…', subNote: '' });
          failProg('Update Failed', sdata.error || 'Could not update.');
          toast(sdata.error || 'Update failed', 'error', 7000);
          setBusy(null);
          return;
        }
      } catch (_) {
        // Fallback to detached script below if self-update cannot complete
      }
      setRestartSplash({ open: false, message: 'Starting again…', subNote: '' });
      setProg({
        open: true,
        title: 'Updating SD Dynamics…',
        message: 'Installing the new version via fallback updater.',
        subNote: 'Please do not close this window. Your books are kept as they are.',
        progress: 40,
        indeterminate: true,
        state: 'running',
      });
    } else {
      startProg(`Running ${prettyAction(action)}…`, 'Please wait while the action completes…', 35);
    }
    try {
      const r = await fetch('/api/control-panel/launch-script', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = await r.json();
      setLastResult({ action, ...data });
      if (data.ok) {
        if (action === 'update') {
          // Switch cleanly to upstream-style in-app "Starting again..." overlay while updater swaps files & restarts
          setProg(p => ({ ...p, open: false }));
          setRestartSplash({
            open: true,
            message: 'Updating & starting again…',
            subNote: 'Installing the latest version. Your books are kept safe — this page reloads automatically when ready.',
          });
        } else {
          doneProg(`${prettyAction(action)} Completed`, 'Completed successfully.');
          toast(`${prettyAction(action)} completed.`, 'success');
        }
      } else {
        failProg(`${prettyAction(action)} Failed`, data.error || 'See details below.');
        toast(`${prettyAction(action)} failed — ${data.error || 'see details below'}`, 'error');
      }
    } catch (e) {
      failProg(`${prettyAction(action)} Failed`, e.message);
      setLastResult({ action, ok: false, error: e.message });
      toast(`${prettyAction(action)} failed — ${e.message}`, 'error');
    } finally {
      setBusy(null);
    }
  };

  const handleOfflineZipPick = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!/\.zip$/i.test(file.name)) {
      toast('Select a valid SD Dynamics update .zip file', 'warning');
      return;
    }
    const ok = await confirmAction({
      title: `Install offline update "${file.name}"?`,
      message: 'A safety backup of your data folder will be created first. Only app code is replaced — your invoices, SQLite database, profiles, signatures & synced settings are NEVER touched.',
      confirmLabel: 'Backup & Install Update',
      tone: 'primary',
    });
    if (!ok) return;
    setBusy('offline-update');
    startProg('Installing Offline Update…', `Reading ${file.name} & creating safety backup…`, 35);
    try {
      const zipBase64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not read ZIP file'));
        reader.readAsDataURL(file);
      });
      const r = await fetch('/api/control-panel/update-from-zip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ zipBase64 }),
      });
      const data = await r.json().catch(() => ({ ok: false, error: 'Invalid server response' }));
      if (!r.ok || !data.ok) {
        failProg('Offline Update Failed', data.error || 'Could not install update ZIP.');
        toast(data.error || 'Offline update failed', 'error', 7000);
        return;
      }
      setProg(p => ({ ...p, open: false }));
      setRestartSplash({
        open: true,
        message: 'Starting again…',
        subNote: `Offline update applied (${data.appVersion ? 'v' + data.appVersion : 'latest'}). Your books are kept safe.`,
      });
    } catch (err) {
      failProg('Offline Update Failed', err.message || String(err));
      toast(err.message || 'Offline update failed', 'error');
    } finally {
      setBusy(null);
    }
  };

  const handleRestartServer = async () => {
    const ok = await confirmAction({
      title: 'Restart SD Dynamics server?',
      message: 'The app will close the server and reconnect automatically in a few seconds. Your books are safe.',
      confirmLabel: 'Restart Now',
      tone: 'primary',
    });
    if (!ok) return;
    setBusy('restart');
    setRestartSplash({ open: true, message: 'Starting again…', subNote: 'Reconnecting to your local SD Dynamics server.' });
    try {
      await fetch('/api/control-panel/restart', { method: 'POST' });
    } catch { /* expected when server exits */ }
    setBusy(null);
  };

  const handleIsolateMasters = async () => {
    const ok = await confirmAction({
      title: 'Isolate multi-business masters?',
      message: 'Creates a full safety backup FIRST, then tags any legacy untagged clients & products to your primary business profile so companies never cross-bleed. Already tagged records are untouched.',
      confirmLabel: 'Backup & Isolate',
      tone: 'primary',
    });
    if (!ok) return;
    setBusy('isolate');
    startProg('Isolating Masters…', 'Creating safety backup & tagging untagged clients/products…', 45);
    try {
      const r = await fetch('/api/control-panel/isolate-masters', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cloneToAll: false }),
      });
      const data = await r.json().catch(() => ({ ok: false, error: 'Invalid response' }));
      setLastResult({ action: 'isolate', ...data });
      if (r.ok && data.ok) {
        doneProg('Master Isolation Complete', data.message || 'Done.');
        toast(data.message || 'Isolation complete', 'success', 6000);
      } else {
        failProg('Isolation Failed', data.error || 'Could not isolate masters.');
        toast(data.error || 'Isolation failed', 'error');
      }
    } catch (e) {
      failProg('Isolation Failed', e.message || String(e));
      toast(e.message || 'Isolation failed', 'error');
    } finally {
      setBusy(null);
    }
  };

  const scriptsUnavailable = status && !status.controlScriptsAvailable;

  return (
    <div className="dashboard-container">
      <RestartingSplash
        open={restartSplash.open}
        title="SD Dynamics"
        message={restartSplash.message}
        subNote={restartSplash.subNote}
        steps={restartSplash.steps || null}
        activeStep={restartSplash.activeStep || 0}
      />
      <ActionProgressModal {...prog} onClose={() => setProg(p => ({ ...p, open: false }))} />
      <input
        ref={zipInputRef}
        type="file"
        accept=".zip,application/zip"
        style={{ display: 'none' }}
        onChange={handleOfflineZipPick}
      />
      <PageHeader
        icon={<HardDrive size={22} />}
        title="Control Panel"
        subtitle="Manage the app — update, backup, restore, move to another PC — without touching batch files."
        meta={status?.launcherType ? `${status.launcherType.toUpperCase()} launcher` : null}
      />

      {scriptsUnavailable && (
        <div className="notice notice-warning" style={{ marginBottom: '1rem' }}>
          <AlertCircle size={18} />
          <div>
            <strong>Launcher scripts not detected.</strong> Update from GitHub may need an installer ZIP.
            <em> Backup, Restore, Move, and Open folders work in-app</em> (data under this install’s <code>data/backups/</code>).
          </div>
        </div>
      )}

      {status && !status.error && (
        <div className="glass-panel p-6 mb-6" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '1rem' }}>
          <StatCell label="App version" value={status.appVersion ? `v${String(status.appVersion).replace(/^v/i, '')}` : '—'} />
          <StatCell label="Platform" value={status.platform} />
          <StatCell label="Node version" value={status.node} />
          <StatCell label="Server port" value={status.port} />
          <StatCell label="Data folder size" value={formatSize(status.dataSizeBytes)} />
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1rem' }}>
        <ActionCard
          icon={<RefreshCw size={22} />}
          title="Update Software"
          body="Pull the latest release from GitHub. Your data folder is snapshotted first and never touched."
          buttonLabel={busy === 'update' ? 'Updating…' : 'Update Now'}
          disabled={!!busy || scriptsUnavailable}
          onClick={() => launchScript('update')}
          variant="primary"
        />
        <ActionCard
          icon={<Download size={22} />}
          title="Backup Data"
          body="Creates a dated snapshot under data/backups/YYYY-MM-DD (same place Open Backups Folder opens)."
          buttonLabel={busy === 'backup' ? 'Backing up…' : 'Create Backup'}
          disabled={!!busy}
          onClick={() => runAction('backup')}
        />
        <ActionCard
          icon={<Upload size={22} />}
          title="Restore Backup"
          body="Restores a daily folder data/backups/YYYY-MM-DD. Does not use backups/auto/ (scheduled). Current data is snapshotted first."
          buttonLabel={busy === 'restore' ? 'Restoring…' : 'Restore from date'}
          disabled={!!busy}
          onClick={handleRestore}
        />
        <ActionCard
          icon={<Package size={22} />}
          title="Move to Another PC"
          body="Builds a ZIP of your live data (in-app, no launcher). Prefer Desktop; Explorer opens the file when ready."
          buttonLabel={busy === 'move' ? 'Exporting…' : 'Export for Move'}
          disabled={!!busy}
          onClick={handleMove}
        />
        <ActionCard
          icon={<FolderOpen size={22} />}
          title="Open Data Folder"
          body="Opens the folder where bills, clients, products, SQLite and settings live."
          buttonLabel="Open"
          disabled={!!busy}
          onClick={() => runAction('open-data-folder')}
        />
        <ActionCard
          icon={<FolderOpen size={22} />}
          title="Open Backups Folder"
          body="Opens data/backups/ — daily YYYY-MM-DD folders + optional auto/ for scheduled snapshots."
          buttonLabel="Open"
          disabled={!!busy}
          onClick={() => runAction('open-backups-folder')}
        />
        <ActionCard
          icon={<FileArchive size={22} />}
          title="Update from File (ZIP)"
          body="Offline update: pick an SD-Dynamics-*-update.zip file. Backs up first and replaces app code only — never touches data/."
          buttonLabel={busy === 'offline-update' ? 'Installing…' : 'Choose ZIP File'}
          disabled={!!busy}
          onClick={() => zipInputRef.current?.click()}
        />
        <ActionCard
          icon={<RotateCw size={22} />}
          title="Restart Server"
          body="Cleanly restarts the local server with the in-app 'Starting again…' screen and auto-reloads when ready."
          buttonLabel={busy === 'restart' ? 'Restarting…' : 'Restart Now'}
          disabled={!!busy}
          onClick={handleRestartServer}
        />
        <ActionCard
          icon={<ShieldCheck size={22} />}
          title="Isolate Multi-Business Masters"
          body="Backup-first migration: tags any legacy untagged clients & products to your primary company so businesses never mix."
          buttonLabel={busy === 'isolate' ? 'Isolating…' : 'Run Isolation'}
          disabled={!!busy}
          onClick={handleIsolateMasters}
        />
        <ActionCard
          icon={<StopCircle size={22} />}
          title="Stop Server"
          body="Shuts down the local Node server. Re-open from the launcher / shortcut to start again."
          buttonLabel={busy === 'stop' ? 'Stopping…' : 'Stop Server'}
          disabled={!!busy || scriptsUnavailable}
          onClick={() => launchScript('stop')}
          variant="danger"
        />
      </div>

      {netInfo && (
        <div className="glass-panel mt-6" style={{ padding: '1rem 1.15rem', display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          {/* Compact Permanent Server Port bar */}
          <div style={{
            display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between',
            gap: '0.65rem 1rem', paddingBottom: '0.75rem', borderBottom: '1px solid var(--border)',
          }}>
            <div style={{ minWidth: 220 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--primary)', fontWeight: 700, fontSize: '0.9rem' }}>
                <Lock size={15} /> Permanent Server Port <span style={{ fontWeight: 500, color: 'var(--text-muted)', fontSize: '0.75rem' }}>(Google Drive OAuth)</span>
              </div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: 2 }}>
                Locked in <code>data/port.txt</code> · URI: <code>http://127.0.0.1:{portInput || netInfo.activePort}</code>
                {Number(portInput) !== Number(netInfo.activePort) && <span style={{ color: '#d97706', marginLeft: 6 }}>(Restart to apply)</span>}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <input
                type="number"
                min="1024"
                max="65535"
                className="form-input"
                style={{ width: 96, height: 32, fontSize: '0.85rem', fontWeight: 700 }}
                value={portInput}
                onChange={e => setPortInput(e.target.value)}
              />
              <button type="button" className="btn btn-primary btn-sm" disabled={savingPort} onClick={savePermanentPort}>
                {savingPort ? 'Saving…' : 'Save Port'}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  const uri = `http://127.0.0.1:${portInput || netInfo.activePort}`;
                  navigator.clipboard?.writeText(uri).then(() => toast(`Copied ${uri}`, 'success')).catch(() => {});
                }}
              >
                <Copy size={12} /> Copy URI
              </button>
            </div>
          </div>

          {/* Compact full-width Phone/Tablet Pairing panel */}
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: 138, flexShrink: 0 }}>
              {qrDataUrl ? (
                <img src={qrDataUrl} alt="Mobile pairing QR" style={{ width: 138, height: 138, borderRadius: 10, background: '#fff', padding: 5, border: '1px solid var(--border)', boxSizing: 'border-box' }} />
              ) : (
                <div style={{ width: 138, height: 138, borderRadius: 10, background: '#fff', border: '1px dashed var(--border)', display: 'grid', placeItems: 'center', fontSize: 11, color: 'var(--text-muted)', textAlign: 'center', padding: 6, boxSizing: 'border-box' }}>
                  Click &ldquo;New QR code&rdquo;
                </div>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={pairBusy}
                onClick={createNewPairingQr}
                style={{ width: '100%', fontSize: '0.72rem', padding: '4px 6px' }}
              >
                {pairBusy ? 'Generating…' : 'Show a new QR code'}
              </button>
              <div style={{ fontSize: '0.65rem', color: 'var(--text-muted)', textAlign: 'center' }}>
                {pairInfo.activePair
                  ? <>Once, until <strong>{pairExpiryLabel}</strong></>
                  : 'Valid 10 min · one-time'}
              </div>
              <select
                className="form-input"
                aria-label="Address for the code"
                value={selectedQrHost}
                onChange={e => setSelectedQrHost(e.target.value)}
                style={{ width: '100%', fontSize: '0.7rem', padding: '3px 5px', borderRadius: 7 }}
              >
                {(netInfo.lanIps || []).map(ip => (
                  <option key={ip.url} value={ip.url}>
                    {ip.address} ({ip.name})
                  </option>
                ))}
                {netInfo.localUrl && (
                  <option value={netInfo.localUrl}>127.0.0.1 (This PC only)</option>
                )}
                <option value="__custom__">Custom / Tailscale / HTTPS…</option>
              </select>
              {selectedQrHost === '__custom__' && (
                <input
                  type="text"
                  className="form-input"
                  placeholder="https://your-tailscale-url"
                  value={customQrUrl}
                  onChange={e => setCustomQrUrl(e.target.value)}
                  style={{ width: '100%', fontSize: '0.7rem', padding: '3px 5px', borderRadius: 7 }}
                />
              )}
            </div>

            <div style={{ minWidth: 260, flex: 1, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: '0.9rem' }}>
                  <Smartphone size={15} color="var(--primary)" /> Use on phone or tablet (One-time pairing)
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className={`btn btn-sm ${netInfo.lanConfigured || netInfo.lanEnabled ? 'btn-secondary' : 'btn-primary'}`}
                    style={{ fontSize: 11.5, padding: '4px 10px' }}
                    onClick={async () => {
                      const next = !(netInfo.lanConfigured || netInfo.lanEnabled);
                      try {
                        const r = await fetch('/api/control-panel/set-lan-access', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ enabled: next }),
                        });
                        const j = await r.json();
                        if (!r.ok || !j.ok) throw new Error(j.error || 'Failed');
                        setNetInfo(prev => prev ? { ...prev, lanConfigured: next } : prev);
                        toast(j.message, 'success', 6500);
                      } catch (e) {
                        toast(e?.message || 'Could not update Wi-Fi setting', 'error');
                      }
                    }}
                  >
                    {netInfo.lanConfigured || netInfo.lanEnabled ? 'Disable Wi-Fi Access' : 'Enable Wi-Fi Access'}
                  </button>
                  {baseQrHost && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ fontSize: 11.5, padding: '4px 10px' }}
                      onClick={() => {
                        navigator.clipboard?.writeText(activeQrUrl || baseQrHost).then(() => toast('Pairing address copied', 'success')).catch(() => {});
                      }}
                    >
                      <Copy size={12} /> Copy address
                    </button>
                  )}
                </div>
              </div>

              <div style={{ fontSize: '0.72rem', color: '#78350f', background: '#fef3c7', border: '1px solid #fde68a', borderRadius: 8, padding: '6px 10px', lineHeight: 1.4 }}>
                <strong>Firewall tip:</strong> If Windows asks about <em>Node.js</em>, tick <strong>Private networks</strong> only (leave Public unticked) → <strong>Allow</strong>.
              </div>

              <ol style={{ margin: 0, paddingLeft: 18, fontSize: '0.74rem', color: 'var(--text)', lineHeight: 1.45 }}>
                <li>Same Wi-Fi (or Tailscale/VPN) → scan QR or open <code>{baseQrHost ? `${baseQrHost}/pair` : '—'}</code>.</li>
                <li>Match the <strong>Security code</strong> below on your phone, then tap <strong>Pair &amp; Open App</strong> (PIN required if enabled).</li>
              </ol>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '6px 10px', borderRadius: 8, background: 'var(--bg-secondary)', border: '1px solid var(--border)', fontSize: '0.72rem' }}>
                  <span style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>Security code</span>
                  <strong style={{ fontFamily: 'monospace', letterSpacing: '0.06em', fontSize: '0.74rem', whiteSpace: 'nowrap' }}>{pairInfo.fingerprint || '—'}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '6px 10px', borderRadius: 8, background: 'var(--bg-secondary)', border: '1px solid var(--border)', fontSize: '0.72rem' }}>
                  <span style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>Pairing code</span>
                  <strong style={{ fontFamily: 'monospace', letterSpacing: '0.08em', fontSize: '0.78rem', color: 'var(--primary)', whiteSpace: 'nowrap' }}>
                    {pairInfo.activePair?.pairingCode || '—'}
                  </strong>
                </div>
              </div>

              <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', lineHeight: 1.35 }}>
                {netInfo.lanEnabled
                  ? `Same Wi-Fi ready on port ${netInfo.activePort || ''}.`
                  : netInfo.lanConfigured
                    ? 'Wi-Fi Access saved ON — restart SD Dynamics once so your phone can connect.'
                    : 'Localhost-only (127.0.0.1). Enable Wi-Fi Access and restart once for phone access.'}
                {' '}Outside Wi-Fi? Use <strong>Tailscale</strong> or Cloudflare Tunnel (never raw port-forwarding).
              </div>

              {pairInfo.devices.length > 0 && (
                <div style={{ padding: '7px 10px', borderRadius: 8, background: 'var(--bg-secondary)', border: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <span style={{ fontSize: '0.72rem', fontWeight: 700 }}>Paired devices ({pairInfo.devices.length})</span>
                    <button type="button" className="btn btn-secondary btn-sm" style={{ fontSize: '0.67rem', padding: '1px 7px', color: '#dc2626' }} onClick={() => revokePairedDevice('', true)}>
                      Disconnect all
                    </button>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    {pairInfo.devices.map(d => (
                      <div key={d.sid} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.71rem', gap: 8 }}>
                        <span><strong>{d.label}</strong> · <span style={{ color: 'var(--text-muted)' }}>{d.ip}</span></span>
                        <button type="button" className="btn btn-secondary btn-sm" style={{ fontSize: '0.66rem', padding: '1px 7px', color: '#dc2626' }} onClick={() => revokePairedDevice(d.sid)}>
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {lastResult && (
        <div className="glass-panel p-4 mt-6" style={{ borderLeft: `4px solid ${lastResult.ok ? '#16a34a' : '#dc2626'}` }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
            {lastResult.ok ? <CheckCircle size={18} color="#16a34a" /> : <AlertCircle size={18} color="#dc2626" />}
            <strong>{prettyAction(lastResult.action)} — {lastResult.ok ? 'Completed' : 'Failed'}</strong>
          </div>
          {lastResult.message && <p style={{ margin: 0, fontSize: '0.9rem' }}>{lastResult.message}</p>}
          {lastResult.path && <p style={{ margin: '0.4rem 0 0', fontSize: '0.85rem', wordBreak: 'break-all' }}>{lastResult.path}</p>}
          {lastResult.error && <p style={{ margin: '0.4rem 0 0', fontSize: '0.85rem', color: '#f87171' }}>{lastResult.error}</p>}
          {lastResult.note && <p style={{ margin: '0.4rem 0 0', fontSize: '0.85rem', color: 'var(--text-muted)' }}>{lastResult.note}</p>}
        </div>
      )}
    </div>
  );
}

function StatCell({ label, value }) {
  return (
    <div>
      <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{label}</div>
      <div style={{ fontSize: '0.95rem', fontWeight: 600, marginTop: '0.2rem', wordBreak: 'break-all' }}>{value || '—'}</div>
    </div>
  );
}

function ActionCard({ icon, title, body, buttonLabel, disabled, onClick, variant }) {
  const bg = variant === 'primary' ? 'var(--primary)' : variant === 'danger' ? '#dc2626' : 'var(--bg-secondary)';
  const color = (variant === 'primary' || variant === 'danger') ? '#fff' : 'var(--text)';
  return (
    <div className="glass-panel p-6" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', color: 'var(--primary)' }}>
        {icon}
        <h3 style={{ margin: 0, fontSize: '1rem' }}>{title}</h3>
      </div>
      <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-muted)', flex: 1 }}>{body}</p>
      <button
        type="button"
        className="btn"
        style={{ background: bg, color, border: 'none', alignSelf: 'flex-start' }}
        disabled={disabled}
        onClick={onClick}
      >
        {buttonLabel}
      </button>
    </div>
  );
}
