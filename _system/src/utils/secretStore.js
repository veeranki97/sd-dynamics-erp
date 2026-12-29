// Local secret protection helper using Windows DPAPI (CurrentUser scope).
// Secrets are passed via stdin to PowerShell so plaintext never appears on
// the process command line or in logs.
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
 * Encrypt a plaintext secret with Windows DPAPI (CurrentUser).
 * Idempotent: returns already-protected values unchanged.
 * Falls back to plaintext on non-Windows hosts or if DPAPI is unavailable.
 */
export function protectSecret(plain) {
  const s = plain == null ? '' : String(plain);
  if (!s) return '';
  if (isProtectedSecret(s)) return s;
  if (process.platform !== 'win32') return s;
  try {
    const b64 = Buffer.from(s, 'utf8').toString('base64');
    const enc = runDpapi('protect', b64);
    if (enc) return DPAPI_PREFIX + enc;
    console.warn('[secretStore] DPAPI protect failed — keeping value unprotected');
    return s;
  } catch (e) {
    console.warn('[secretStore] DPAPI protect error:', e?.message || e);
    return s;
  }
}

/**
 * Decrypt a DPAPI-protected secret, or return legacy plaintext as-is.
 */
export function revealSecret(stored) {
  const s = stored == null ? '' : String(stored);
  if (!s) return '';
  if (!isProtectedSecret(s)) return s;
  const payload = s.slice(DPAPI_PREFIX.length);
  if (process.platform !== 'win32') {
    throw new Error('DPAPI-encrypted SMTP password can only be decrypted on the Windows PC/user account that saved it.');
  }
  const decB64 = runDpapi('unprotect', payload);
  if (!decB64) {
    throw new Error('Could not decrypt stored SMTP password (saved under a different Windows user or corrupted). Re-enter it in Settings → Mail & templates.');
  }
  return Buffer.from(decB64, 'base64').toString('utf8');
}
