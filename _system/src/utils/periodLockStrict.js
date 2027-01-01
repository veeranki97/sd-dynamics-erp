// Strict, fail-closed period-lock reader shared by server.js and unit tests.
// Supports both SQLite-only (SD_JSON_MIRROR=0) and JSON-mirror deployments.
import fs from 'node:fs';

function extractValidatedLockedMonths(meta, sourceLabel) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    throw new Error(`Period-lock metadata (${sourceLabel}) has invalid format.`);
  }
  if (meta.lockedMonths == null) return [];
  if (!Array.isArray(meta.lockedMonths)) {
    throw new Error(`Period-lock metadata (${sourceLabel}.lockedMonths) is not an array.`);
  }
  return meta.lockedMonths;
}

/**
 * Reads lockedMonths with fail-closed semantics:
 *   1. If SQLite is ready and returns a meta row ('meta', 'app'), validate and use it.
 *      (If SQLite throws, fail closed — NEVER fall back to stale JSON!)
 *   2. Otherwise read metaFilePath on disk:
 *      - ENOENT → [] (fresh install before meta.json exists)
 *      - Any read/parse/schema error → throw (caller responds HTTP 503).
 */
export function readLockedMonthsStrict({
  metaFilePath,
  sqliteReady = false,
  sqliteGetMeta = null,
} = {}) {
  if (sqliteReady && typeof sqliteGetMeta === 'function') {
    let row;
    try {
      row = sqliteGetMeta();
    } catch (e) {
      throw new Error('Could not read period-lock metadata from SQLite: ' + (e?.message || 'SQLite error'));
    }
    if (row !== undefined && row !== null) {
      return extractValidatedLockedMonths(row, 'sqlite:meta.app');
    }
  }

  let raw;
  try {
    raw = fs.readFileSync(metaFilePath, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return [];
    throw new Error('Could not read period-lock metadata: ' + (e?.message || 'IO error'));
  }
  let meta;
  try {
    meta = raw.trim() ? JSON.parse(raw) : {};
  } catch (e) {
    throw new Error('Period-lock metadata (meta.json) is corrupted: ' + (e?.message || 'invalid JSON'));
  }
  return extractValidatedLockedMonths(meta, 'meta.json');
}
