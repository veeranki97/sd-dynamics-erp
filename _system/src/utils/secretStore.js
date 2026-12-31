/* global process, Buffer */
// Local secret protection helper using Windows DPAPI (CurrentUser scope).
// Secrets are passed via stdin to PowerShell so plaintext never appears on
// the process command line or in logs.
// Fail-closed on Windows: NEVER writes or returns plaintext if DPAPI fails.
import { spawnSync } from 'child_process';

const DPAPI_PREFIX = 'dpapi:v1:';

export function isProtectedSecret(value) {
  return typeof value === 'string' && value.startsWith(DPAPI_PREFIX);
}

function runDpapi(mode, inputB64) {
  if (process.platform !== 'win32') return null;
  const script = mode === 'protect'
    ? [
        '$ErrorActionPreference = "Stop"',
        'Add-Type -AssemblyName System.Security',
        '$in = [Console]::In.ReadToEnd().Trim()',
        '$bytes = [Convert]::FromBase64String($in)',
        '$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
        '[Console]::Out.Write([Convert]::ToBase64String($enc))',
      ].join('; ')
    : [
        '$ErrorActionPreference = "Stop"',
        'Add-Type -AssemblyName System.Security',
        '$in = [Console]::In.ReadToEnd().Trim()',
        '$bytes = [Convert]::FromBase64String($in)',
        '$dec = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
        '[Console]::Out.Write([Convert]::ToBase64String($dec))',
      ].join('; ');

  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      input: inputB64,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 8000,
    },
  );
  if (res.status !== 0 || !res.stdout) return null;
  const out = String(res.stdout).trim();
  return out || null;
}

/**
 * Internal dependency-injectable protect helper for unit testing.
 * Windows production MUST fail closed: throws if DPAPI protection fails.
 * Non-Windows development/CI environments remain explicitly separated.
 */
export function _protectSecretWithRunner(plain, { platform = process.platform, runDpapiFn = runDpapi } = {}) {
  const s = plain == null ? '' : String(plain);
  if (!s) return '';
  if (isProtectedSecret(s)) return s;
  if (platform !== 'win32') {
    // Non-Windows host: DPAPI is unavailable; return plaintext only outside win32.
    return s;
  }
  const b64 = Buffer.from(s, 'utf8').toString('base64');
  let enc;
  try {
    enc = runDpapiFn('protect', b64);
  } catch (e) {
    throw new Error('Windows DPAPI encryption failed — secret was NOT saved. (' + (e?.message || 'DPAPI error') + ')');
  }
  if (!enc || typeof enc !== 'string' || !enc.trim()) {
    throw new Error('Windows DPAPI encryption unavailable — secret was NOT saved in plaintext.');
  }
  return DPAPI_PREFIX + enc.trim();
}

/**
 * Encrypt a plaintext secret with Windows DPAPI (CurrentUser).
 * Idempotent: returns already-protected values unchanged.
 * Fails closed on Windows — throws instead of persisting plaintext.
 */
export function protectSecret(plain) {
  return _protectSecretWithRunner(plain);
}

/**
 * Decrypt a DPAPI-protected secret, or return legacy plaintext as-is
 * (for transparent migration compatibility).
 */
export function revealSecret(stored) {
  const s = stored == null ? '' : String(stored);
  if (!s) return '';
  if (!isProtectedSecret(s)) return s;
  const payload = s.slice(DPAPI_PREFIX.length);
  if (process.platform !== 'win32') {
    throw new Error('DPAPI-encrypted secret can only be decrypted on the Windows PC/user account that saved it.');
  }
  const decB64 = runDpapi('unprotect', payload);
  if (!decB64) {
    throw new Error('Could not decrypt stored secret (saved under a different Windows user or corrupted). Re-enter it in Settings.');
  }
  return Buffer.from(decB64, 'base64').toString('utf8');
}
