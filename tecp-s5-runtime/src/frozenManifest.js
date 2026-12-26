import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../../tecp/src/workerCapabilityToken.js';
import {
  S5_CONTROL_DIR,
  S5_DATA_DIR,
  S5_GRANT_PATH,
  S5_PRINCIPALS_PATH,
  S5_SESSION_META_DIR,
  S5_STATE_DIR,
  S5_TRUST_KID,
  S5_TRUST_PUBKEY,
  s5RuntimePaths,
} from './osPrincipal.js';
import { readInstallationBaseline } from './installationBaseline.js';

export const S5_FROZEN_MANIFEST_KIND = 'TECP_S5_FROZEN_PRESTART_MANIFEST_V1';

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function git(worktree, args) {
  return execFileSync('git', ['-c', `safe.directory=${worktree}`, '-C', worktree, ...args], {
    encoding: 'utf8',
    timeout: 30_000,
  }).trim();
}

function walkFiles(root, acc = []) {
  if (!existsSync(root)) return acc;
  const st = statSync(root);
  if (st.isFile()) {
    acc.push(root);
    return acc;
  }
  if (!st.isDirectory()) return acc;
  for (const name of readdirSync(root).sort()) {
    if (name === '.' || name === '..' || name === '.git' || name === 'node_modules') continue;
    walkFiles(path.join(root, name), acc);
  }
  return acc;
}

function hashTree(root, relativeTo) {
  return walkFiles(root).map((abs) => ({
    path: path.relative(relativeTo, abs).split(path.sep).join('/'),
    sha256: sha256File(abs),
  }));
}

export function canonicalFrozenManifest(manifest) {
  return canonicalJson(manifest);
}

export function hashFrozenManifest(manifest) {
  return createHash('sha256').update(canonicalFrozenManifest(manifest)).digest('hex');
}

export function buildFrozenPrestartManifest() {
  const paths = s5RuntimePaths();
  const impl = paths.implementationClone;
  const cloneFiles = [
    ...hashTree(path.join(impl, 'tecp-s5-runtime'), impl),
    ...hashTree(path.join(impl, 'tecp-task-manager'), impl),
    ...hashTree(path.join(impl, 'tecp'), impl),
  ].sort((a, b) => a.path.localeCompare(b.path));
  const snapshotFiles = hashTree(paths.snapshotRoot, paths.snapshotRoot)
    .sort((a, b) => a.path.localeCompare(b.path));
  const worktrees = paths.slots.map((slot) => ({
    slot: slot.slot,
    principalId: slot.principalId,
    sessionId: slot.sessionId,
    worktreePath: slot.worktreePath,
    head: existsSync(path.join(slot.worktreePath, '.git')) ? git(slot.worktreePath, ['rev-parse', 'HEAD']) : null,
  }));
  const baseline = readInstallationBaseline(paths);
  return {
    kind: S5_FROZEN_MANIFEST_KIND,
    baselineSha: paths.baselineSha,
    sourceTreeDigest: baseline.ok ? baseline.sourceTreeDigest : null,
    implementationHead: existsSync(path.join(impl, '.git')) ? git(impl, ['rev-parse', 'HEAD']) : null,
    cloneFiles,
    snapshotFiles,
    wrapperSha256: existsSync(paths.wrapperPath) ? sha256File(paths.wrapperPath) : null,
    containSha256: existsSync(paths.containPath) ? sha256File(paths.containPath) : null,
    trustPubSha256: existsSync(paths.isolated ? paths.trustPub : S5_TRUST_PUBKEY)
      ? sha256File(paths.isolated ? paths.trustPub : S5_TRUST_PUBKEY) : null,
    trustKid: existsSync(paths.isolated ? paths.trustKid : S5_TRUST_KID)
      ? readFileSync(paths.isolated ? paths.trustKid : S5_TRUST_KID, 'utf8').trim() : null,
    rule01Sha256: existsSync(paths.rule01Path) ? sha256File(paths.rule01Path) : null,
    rule02Sha256: existsSync(paths.rule02Path) ? sha256File(paths.rule02Path) : null,
    principalsSha256: existsSync(paths.isolated ? paths.principalsPath : S5_PRINCIPALS_PATH)
      ? sha256File(paths.isolated ? paths.principalsPath : S5_PRINCIPALS_PATH) : null,
    sessionMeta: existsSync(paths.isolated ? paths.sessionMetaDir : S5_SESSION_META_DIR)
      ? hashTree(paths.isolated ? paths.sessionMetaDir : S5_SESSION_META_DIR, paths.isolated ? paths.sessionMetaDir : S5_SESSION_META_DIR)
      : [],
    nodeBinPath: paths.nodeBin || null,
    nodeBinBytes: existsSync(paths.nodeBin) ? statSync(paths.nodeBin).size : null,
    sdkPackageSha256: existsSync(path.join(paths.snapshotRoot, 'tecp-s5-runtime', 'node_modules', '@cursor', 'sdk', 'package.json'))
      ? sha256File(path.join(paths.snapshotRoot, 'tecp-s5-runtime', 'node_modules', '@cursor', 'sdk', 'package.json'))
      : null,
    worktrees,
    mutableState: paths.isolated ? [
      paths.dataDir,
      paths.heartbeatDir,
      paths.bindingDir,
      paths.reservationDir,
      paths.containmentDir,
      paths.evidenceDir,
      paths.consumedLog,
      paths.revokedLog,
      paths.grantPath,
    ] : [
      S5_DATA_DIR,
      path.join(S5_STATE_DIR, 'heartbeats'),
      path.join(S5_CONTROL_DIR, 'session-bindings'),
      path.join(S5_CONTROL_DIR, 'provider-reservations'),
      path.join(S5_STATE_DIR, 'containment'),
      path.join(S5_DATA_DIR, 'evidence'),
      path.join(S5_CONTROL_DIR, 'consumed.jti.log'),
      path.join(S5_CONTROL_DIR, 'revoked.jti.log'),
      S5_GRANT_PATH,
    ],
  };
}

export function verifyFrozenPrestartManifest(expectedSha256) {
  const paths = s5RuntimePaths();
  if (!existsSync(paths.frozenManifestPath)) {
    return { ok: false, code: 'FROZEN_MANIFEST_MISSING' };
  }
  const stored = JSON.parse(readFileSync(paths.frozenManifestPath, 'utf8'));
  const storedHash = hashFrozenManifest(stored);
  const live = buildFrozenPrestartManifest();
  const liveHash = hashFrozenManifest(live);
  if (storedHash !== expectedSha256) {
    return { ok: false, code: 'DENY_FROZEN_MANIFEST_MISMATCH', storedHash, expectedSha256 };
  }
  if (liveHash !== storedHash) {
    return { ok: false, code: 'DENY_FROZEN_MANIFEST_MISMATCH', liveHash, storedHash };
  }
  return { ok: true, code: 'OK', hash: storedHash };
}
