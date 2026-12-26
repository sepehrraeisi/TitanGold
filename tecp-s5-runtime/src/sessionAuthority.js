/**
 * Session-side authority delivery.
 * Live restricted sessions never read privileged trust, grant, credential, or
 * JTI files from the filesystem. The root wrapper validates those inputs and
 * passes them on inherited file descriptors.
 */

import os from 'node:os';
import { closeSync, fstatSync, readFileSync } from 'node:fs';
import { s5RuntimePaths } from './osPrincipal.js';

export const S5_SESSION_FD_ENV = Object.freeze({
  credential: 'TECP_S5_CREDENTIAL_FD',
  grant: 'TECP_S5_GRANT_FD',
  trustPub: 'TECP_S5_TRUST_PUB_FD',
  trustKid: 'TECP_S5_TRUST_KID_FD',
  principals: 'TECP_S5_PRINCIPALS_FD',
  revoked: 'TECP_S5_REVOKED_FD',
  consumed: 'TECP_S5_CONSUMED_FD',
  freeze: 'TECP_S5_FREEZE_FD',
  instruction: 'TECP_S5_INSTRUCTION_FD',
});

const S4_LIVE_SESSION_UIDS = Object.freeze(new Set([992, 993, 994, 995, 996]));

export function fdNumber(envName) {
  const value = Number(process.env[envName] || '');
  return Number.isInteger(value) && value >= 3 ? value : null;
}

export function isLiveRestrictedSession() {
  const paths = s5RuntimePaths();
  if (paths.isolated) return false;
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  if (!Number.isInteger(uid) || uid === 0) return false;
  // S4 session UIDs must never be treated as S5 restricted sessions.
  if (S4_LIVE_SESSION_UIDS.has(uid)) return false;
  let username = '';
  try {
    username = os.userInfo().username || '';
  } catch {
    username = '';
  }
  if (/^tecp-s4-/.test(username) || username === 'tecp-s4-broker') return false;
  if (/^tecp-s5-[1-5]$/.test(username)) return true;
  return false;
}

function deny(code, extra = {}) {
  return { ok: false, code, ...extra };
}

export function readInheritedRootFd(envName, { allowEmpty = false, closeAfter = false } = {}) {
  const fd = fdNumber(envName);
  if (fd === null) return deny('DENY_INHERITED_FD_MISSING', { envName });
  let st;
  try {
    st = fstatSync(fd);
  } catch (err) {
    return deny('DENY_INHERITED_FD_UNREADABLE', { envName, message: err.message });
  }
  if (st.uid !== 0) return deny('DENY_UNTRUSTED_FD_OWNER', { envName, uid: st.uid });
  if ((st.mode & 0o022) !== 0) return deny('DENY_WRITABLE_FD', { envName });
  let text;
  try {
    text = readFileSync(fd, 'utf8');
  } catch (err) {
    return deny('DENY_INHERITED_FD_UNREADABLE', { envName, message: err.message });
  } finally {
    if (closeAfter) {
      try { closeSync(fd); } catch { /* already closed */ }
      delete process.env[envName];
    }
  }
  if (!allowEmpty && (!text || !String(text).trim())) {
    return deny('DENY_INHERITED_FD_EMPTY', { envName });
  }
  return { ok: true, code: 'OK', fd, text, bytes: Buffer.byteLength(text) };
}

export function loadSessionGrantEnvelope() {
  const loaded = readInheritedRootFd(S5_SESSION_FD_ENV.grant);
  if (!loaded.ok) return { ...loaded, envelope: null };
  try {
    return { ok: true, code: 'OK', envelope: JSON.parse(loaded.text) };
  } catch (err) {
    return { ok: false, code: 'AUTHORITY_ENVELOPE_MALFORMED', message: err.message, envelope: null };
  }
}

export function loadSessionTrust() {
  const pub = readInheritedRootFd(S5_SESSION_FD_ENV.trustPub);
  if (!pub.ok) return { ok: false, allowed: false, decision: 'DENY_OWNER_TRUST_MISSING', reasons: [pub.code], grant: null };
  const kid = readInheritedRootFd(S5_SESSION_FD_ENV.trustKid);
  if (!kid.ok) return { ok: false, allowed: false, decision: 'DENY_OWNER_TRUST_MISSING', reasons: [kid.code], grant: null };
  const publicKeyPem = pub.text;
  const kidValue = kid.text.trim();
  if (/BEGIN .*PRIVATE KEY/i.test(publicKeyPem)) {
    return { ok: false, allowed: false, decision: 'DENY_PRIVATE_KEY_IN_TRUST', reasons: ['PRIVATE_KEY_FORBIDDEN_IN_TRUST_REGISTRY'], grant: null };
  }
  if (!kidValue || !publicKeyPem.includes('BEGIN PUBLIC KEY')) {
    return { ok: false, allowed: false, decision: 'DENY_OWNER_TRUST_MISSING', reasons: ['S5_OWNER_TRUST_EMPTY_OR_MALFORMED'], grant: null };
  }
  return Object.freeze({ ok: true, allowed: true, decision: 'ALLOW', kid: kidValue, publicKeyPem });
}

export function loadSessionPrincipalRegistry() {
  const loaded = readInheritedRootFd(S5_SESSION_FD_ENV.principals);
  if (!loaded.ok) return { ok: false, code: 'PRINCIPAL_REGISTRY_MISSING', principals: null, reason: loaded.code };
  try {
    return { ok: true, code: 'OK', principals: JSON.parse(loaded.text) };
  } catch (err) {
    return { ok: false, code: 'PRINCIPAL_REGISTRY_MALFORMED', message: err.message, principals: null };
  }
}

export function loadSessionJtiText(kind) {
  const envName = kind === 'revoked' ? S5_SESSION_FD_ENV.revoked : S5_SESSION_FD_ENV.consumed;
  const loaded = readInheritedRootFd(envName, { allowEmpty: true });
  if (!loaded.ok) return loaded;
  return loaded;
}

export function loadSessionInstructionText() {
  return readInheritedRootFd(S5_SESSION_FD_ENV.instruction);
}

export function loadSessionFrozenManifest() {
  const loaded = readInheritedRootFd(S5_SESSION_FD_ENV.freeze);
  if (!loaded.ok) return { ok: false, code: loaded.code, manifest: null };
  try {
    return { ok: true, code: 'OK', manifest: JSON.parse(loaded.text), text: loaded.text };
  } catch (err) {
    return { ok: false, code: 'FROZEN_MANIFEST_MALFORMED', message: err.message, manifest: null };
  }
}

export function readSessionCredential() {
  const loaded = readInheritedRootFd(S5_SESSION_FD_ENV.credential, { closeAfter: true });
  if (!loaded.ok) return loaded;
  const apiKey = loaded.text.trim();
  if (!apiKey) return deny('SDK_CREDENTIAL_MISSING');
  return { ok: true, code: 'OK', apiKey };
}

export function closeInheritedSessionFds() {
  const closed = [];
  for (const envName of Object.values(S5_SESSION_FD_ENV)) {
    const fd = fdNumber(envName);
    if (fd === null) continue;
    try { closeSync(fd); } catch { /* already closed */ }
    delete process.env[envName];
    closed.push(fd);
  }
  return { ok: true, code: 'OK', closed };
}
