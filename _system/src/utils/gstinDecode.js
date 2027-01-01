import { GSTIN_STATE_MAP, isValidIndianGSTIN } from '../utils.js';

/**
 * 4th character of Indian PAN / 6th character of GSTIN → Constitution / Entity Type.
 */
export const PAN_ENTITY_TYPES = {
  C: 'Company',
  P: 'Individual / Proprietorship',
  H: 'HUF',
  F: 'Firm / LLP',
  A: 'AOP',
  T: 'Trust',
  B: 'BOI',
  L: 'Local Authority',
  J: 'Artificial Juridical Person',
  G: 'Government',
};

const GSTIN_FORMAT_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

/** Normalize pasted/typed GSTIN: strip spaces, hyphens & punctuation, uppercase, cap at 15 chars for India. */
export function normalizeGstinInput(raw, { maxLen = 15 } = {}) {
  const cleaned = String(raw || '').replace(/[^0-9a-zA-Z]/g, '').toUpperCase();
  return maxLen > 0 ? cleaned.slice(0, maxLen) : cleaned;
}

/**
 * Decode everything embedded inside an Indian GSTIN (offline, instant, no network needed).
 * Handles partial inputs (2+ chars) so users get live feedback while typing or pasting.
 *
 * Returns:
 * - gstin: normalized string (no spaces/dashes, uppercase)
 * - length: normalized length
 * - stateCode: 2-digit code if available
 * - stateName: official state/UT name (legacy code 25 maps to merged UT name for dropdown compatibility)
 * - pan: 10-char PAN once chars 3–12 are valid PAN format
 * - entityCode / entityType: Constitution derived from 4th character of PAN
 * - tds194cRate: suggested TDS u/s 194C rate (1% for Individual/HUF, 2% for others)
 * - regNumber: 13th char registration serial in the state (e.g. '1', '2', 'A')
 * - formatValid: matches 15-char GSTIN regex
 * - checksumValid: passes Mod-36 check digit
 * - valid: formatValid && checksumValid
 * - expectedCheckChar: computed check digit when formatValid is true
 * - error: human-readable error message when length === 15 and invalid
 */
export function decodeIndianGSTIN(raw) {
  const gstin = normalizeGstinInput(raw, { maxLen: 15 });
  const length = gstin.length;
  const stateCode = length >= 2 && /^[0-9]{2}$/.test(gstin.slice(0, 2)) ? gstin.slice(0, 2) : '';
  const rawStateName = stateCode ? (GSTIN_STATE_MAP[stateCode] || '') : '';
  // Match the <select> options in getStatesForCountry('India') for legacy code 25
  const stateName = stateCode === '25'
    ? 'Dadra and Nagar Haveli and Daman and Diu'
    : rawStateName;

  const panCandidate = length >= 12 ? gstin.slice(2, 12) : '';
  const pan = PAN_RE.test(panCandidate) ? panCandidate : '';
  const entityCode = pan ? pan[3] : '';
  const entityType = entityCode ? (PAN_ENTITY_TYPES[entityCode] || '') : '';
  const tds194cRate = entityCode
    ? (entityCode === 'P' || entityCode === 'H' ? '1%' : '2%')
    : '';
  const regNumber = length >= 13 ? gstin[12] : '';

  const formatValid = length === 15 && GSTIN_FORMAT_RE.test(gstin);
  let checksumValid = false;
  let expectedCheckChar = '';
  let error = '';

  if (length === 15) {
    if (!formatValid) {
      error = 'Invalid GSTIN format (expected e.g. 37AAUCS0449Q1ZD)';
    } else {
      const check = isValidIndianGSTIN(gstin);
      if (check.valid) {
        checksumValid = true;
      } else {
        // Compute expected Mod-36 check digit to help spot single-character typos
        const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
        let factor = 1;
        let sum = 0;
        for (let i = 0; i < 14; i++) {
          const cp = chars.indexOf(gstin[i]);
          let prod = factor * cp;
          factor = factor === 1 ? 2 : 1;
          prod = Math.floor(prod / 36) + (prod % 36);
          sum += prod;
        }
        expectedCheckChar = chars[(36 - (sum % 36)) % 36] || '';
        error = expectedCheckChar
          ? `Check-digit mismatch — last char is '${gstin[14]}', expected '${expectedCheckChar}'`
          : (check.message || 'GSTIN check-digit failed.');
      }
    }
  }

  return {
    gstin,
    length,
    stateCode,
    stateName,
    pan,
    entityCode,
    entityType,
    tds194cRate,
    regNumber,
    formatValid,
    checksumValid,
    valid: formatValid && checksumValid,
    expectedCheckChar,
    error,
  };
}
