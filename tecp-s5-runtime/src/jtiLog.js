import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { s5RuntimePaths } from './osPrincipal.js';
import { isLiveRestrictedSession, loadSessionJtiText } from './sessionAuthority.js';

function isolatedFixtureBoundary() {
  return process.env.TECP_S5_ISOLATED_TEST === '1'
    && String(process.env.TECP_S5_TEST_ROOT || '').startsWith('/tmp');
}

function denyJti(code, extra = {}) {
  const err = new Error(code);
  err.code = code;
  Object.assign(err, extra);
  throw err;
}

function readJtiSetFromText(text) {
  const set = new Set();
  for (const line of String(text || '').split('\n')) {
    const jti = line.trim();
    if (!jti) continue;
    if (!/^[A-Za-z0-9._:-]{1,256}$/.test(jti)) {
      denyJti('JTI_LOG_MALFORMED', { line: jti });
    }
    set.add(jti);
  }
  return set;
}

function readJtiSet(filePath) {
  let text;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT' && isolatedFixtureBoundary()) {
      return new Set();
    }
    denyJti(err && err.code === 'ENOENT' ? 'JTI_LOG_MISSING' : 'JTI_LOG_UNREADABLE', {
      path: filePath,
      cause: err && err.code ? err.code : 'READ_FAILED',
    });
  }
  return readJtiSetFromText(text);
}

function inheritedJtiFdPresent(kind) {
  const envName = kind === 'revoked' ? 'TECP_S5_REVOKED_FD' : 'TECP_S5_CONSUMED_FD';
  const value = Number(process.env[envName] || '');
  return Number.isInteger(value) && value >= 3;
}

export function loadConsumedJtis() {
  if (isLiveRestrictedSession() || inheritedJtiFdPresent('consumed')) {
    const loaded = loadSessionJtiText('consumed');
    if (!loaded.ok) denyJti('JTI_LOG_UNREADABLE', { reason: loaded.code });
    return readJtiSetFromText(loaded.text);
  }
  return readJtiSet(s5RuntimePaths().consumedLog);
}

export function loadRevokedJtis() {
  if (isLiveRestrictedSession() || inheritedJtiFdPresent('revoked')) {
    const loaded = loadSessionJtiText('revoked');
    if (!loaded.ok) denyJti('JTI_LOG_UNREADABLE', { reason: loaded.code });
    return readJtiSetFromText(loaded.text);
  }
  return readJtiSet(s5RuntimePaths().revokedLog);
}

export function loadJtiSetsOrDeny() {
  try {
    return {
      ok: true,
      consumedJtis: loadConsumedJtis(),
      revokedJtis: loadRevokedJtis(),
    };
  } catch (err) {
    return { ok: false, code: err.code || 'JTI_LOG_UNREADABLE' };
  }
}

export function consumeJti(jti) {
  if (typeof jti !== 'string' || jti.length === 0) {
    return { ok: false, code: 'INVALID_JTI' };
  }
  const logPath = s5RuntimePaths().consumedLog;
  try {
    if (loadConsumedJtis().has(jti)) {
      return { ok: false, code: 'DENY_REPLAY' };
    }
  } catch (err) {
    return { ok: false, code: err.code || 'JTI_LOG_UNREADABLE' };
  }
  mkdirSync(path.dirname(logPath), { recursive: true, mode: 0o700 });
  appendFileSync(logPath, `${jti}\n`, { encoding: 'utf8' });
  return { ok: true, code: 'OK' };
}

export function revokeJti(jti) {
  if (typeof jti !== 'string' || jti.length === 0) {
    return { ok: false, code: 'INVALID_JTI' };
  }
  const logPath = s5RuntimePaths().revokedLog;
  mkdirSync(path.dirname(logPath), { recursive: true, mode: 0o700 });
  try {
    if (!loadRevokedJtis().has(jti)) {
      appendFileSync(logPath, `${jti}\n`, { encoding: 'utf8' });
    }
  } catch (err) {
    return { ok: false, code: err.code || 'JTI_LOG_UNREADABLE' };
  }
  return { ok: true, code: 'OK' };
}
