import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { s5RuntimePaths } from './osPrincipal.js';
import { isLiveRestrictedSession, loadSessionJtiText } from './sessionAuthority.js';

function readJtiSetFromText(text) {
  const set = new Set();
  for (const line of String(text || '').split('\n')) {
    const jti = line.trim();
    if (jti) set.add(jti);
  }
  return set;
}

function readJtiSet(filePath) {
  if (!existsSync(filePath)) return new Set();
  return readJtiSetFromText(readFileSync(filePath, 'utf8'));
}

export function loadConsumedJtis() {
  if (isLiveRestrictedSession()) {
    const loaded = loadSessionJtiText('consumed');
    if (!loaded.ok) return new Set();
    return readJtiSetFromText(loaded.text);
  }
  return readJtiSet(s5RuntimePaths().consumedLog);
}

export function loadRevokedJtis() {
  if (isLiveRestrictedSession()) {
    const loaded = loadSessionJtiText('revoked');
    if (!loaded.ok) return new Set(['UNREADABLE_REVOKED_JTI_FD']);
    return readJtiSetFromText(loaded.text);
  }
  return readJtiSet(s5RuntimePaths().revokedLog);
}

export function consumeJti(jti) {
  if (typeof jti !== 'string' || jti.length === 0) {
    return { ok: false, code: 'INVALID_JTI' };
  }
  const logPath = s5RuntimePaths().consumedLog;
  if (loadConsumedJtis().has(jti)) {
    return { ok: false, code: 'DENY_REPLAY' };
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
  if (!loadRevokedJtis().has(jti)) {
    appendFileSync(logPath, `${jti}\n`, { encoding: 'utf8' });
  }
  return { ok: true, code: 'OK' };
}
