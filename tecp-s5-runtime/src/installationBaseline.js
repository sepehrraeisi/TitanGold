/**
 * Root-owned S5 installation baseline.
 * Live execution reads only this file. Path listing is not execution authority.
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export const S5_INSTALLATION_BASELINE_KIND = 'TECP_S5_INSTALLATION_BASELINE_V1';
export const S5_LIVE_INSTALLATION_BASELINE_PATH = '/etc/titangold-s5/installation-baseline.json';

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function installationBaselinePath(paths) {
  if (paths && paths.isolated) {
    return path.join(paths.controlDir, 'installation-baseline.json');
  }
  return S5_LIVE_INSTALLATION_BASELINE_PATH;
}

export function observeSourceIdentity(sourceRoot) {
  const sourceCommitSha = execFileSync(
    'git',
    ['-c', `safe.directory=${sourceRoot}`, '-C', sourceRoot, 'rev-parse', 'HEAD'],
    { encoding: 'utf8', timeout: 30_000 },
  ).trim();
  const tree = execFileSync(
    'git',
    ['-c', `safe.directory=${sourceRoot}`, '-C', sourceRoot, 'rev-parse', 'HEAD^{tree}'],
    { encoding: 'utf8', timeout: 30_000 },
  ).trim();
  return {
    sourceCommitSha,
    sourceTreeDigest: sha256(`${sourceCommitSha}:${tree}`),
    gitTree: tree,
  };
}

export function writeInstallationBaseline({
  filePath,
  sourceCommitSha,
  sourceTreeDigest,
  installedAtMs = Date.now(),
} = {}) {
  if (!filePath || !sourceCommitSha || !sourceTreeDigest) {
    return { ok: false, code: 'INSTALLATION_BASELINE_INCOMPLETE' };
  }
  mkdirSync(path.dirname(filePath), { recursive: true });
  const record = {
    kind: S5_INSTALLATION_BASELINE_KIND,
    sourceCommitSha,
    sourceTreeDigest,
    installedAtMs,
  };
  writeFileSync(filePath, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o644 });
  return { ok: true, code: 'OK', record };
}

function ownerModeOk(filePath, isolated) {
  const link = lstatSync(filePath);
  if (link.isSymbolicLink()) return { ok: false, code: 'INSTALLATION_BASELINE_SYMLINK' };
  const st = statSync(filePath);
  if (!st.isFile()) return { ok: false, code: 'INSTALLATION_BASELINE_NOT_REGULAR_FILE' };
  if (isolated) return { ok: true };
  if (st.uid !== 0) return { ok: false, code: 'INSTALLATION_BASELINE_NOT_ROOT_OWNED' };
  if ((st.mode & 0o022) !== 0) return { ok: false, code: 'INSTALLATION_BASELINE_WRITABLE' };
  return { ok: true };
}

function git(root, args) {
  return execFileSync('git', ['-c', `safe.directory=${root}`, '-C', root, ...args], {
    encoding: 'utf8',
    timeout: 30_000,
  }).trim();
}

export function verifyInstalledBaselineIntegrity(paths, baseline) {
  if (!paths || !baseline || !baseline.ok) {
    return { ok: false, code: 'INSTALLATION_BASELINE_REQUIRED' };
  }
  if (paths.isolated) {
    if (!Array.isArray(paths.slots)) {
      return { ok: false, code: 'INSTALLATION_BASELINE_REQUIRED' };
    }
    for (const slot of paths.slots) {
      if (!slot || typeof slot.worktreePath !== 'string' || !slot.worktreePath) {
        return { ok: false, code: 'INSTALLATION_BASELINE_REQUIRED' };
      }
      const gitDir = path.join(slot.worktreePath, '.git');
      if (!existsSync(gitDir)) continue;
      const head = git(slot.worktreePath, ['rev-parse', 'HEAD']);
      if (head !== baseline.sourceCommitSha) {
        return { ok: false, code: 'STALE_INSTALLATION_BASELINE', slot: slot.slot, head };
      }
    }
    return { ok: true, code: 'OK' };
  }
  const sourceRoot = paths.implementationClone;
  if (typeof sourceRoot !== 'string' || !sourceRoot) {
    return { ok: false, code: 'INSTALLATION_BASELINE_REQUIRED' };
  }
  if (!Array.isArray(paths.slots)) {
    return { ok: false, code: 'INSTALLATION_BASELINE_REQUIRED' };
  }
  if (existsSync(path.join(sourceRoot, '.git'))) {
    const dirty = git(sourceRoot, ['status', '--porcelain']);
    if (dirty) return { ok: false, code: 'INSTALLATION_SOURCE_DIRTY' };
    const observed = observeSourceIdentity(sourceRoot);
    if (observed.sourceCommitSha !== baseline.sourceCommitSha) {
      return { ok: false, code: 'STALE_INSTALLATION_BASELINE' };
    }
    if (observed.sourceTreeDigest !== baseline.sourceTreeDigest) {
      return { ok: false, code: 'INSTALLATION_SOURCE_TREE_MISMATCH' };
    }
  }
  for (const slot of paths.slots) {
    if (!slot || typeof slot.worktreePath !== 'string' || !slot.worktreePath) {
      return { ok: false, code: 'INSTALLATION_BASELINE_REQUIRED' };
    }
    const gitDir = path.join(slot.worktreePath, '.git');
    if (!existsSync(gitDir)) continue;
    const head = git(slot.worktreePath, ['rev-parse', 'HEAD']);
    if (head !== baseline.sourceCommitSha) {
      return { ok: false, code: 'STALE_INSTALLATION_BASELINE', slot: slot.slot, head };
    }
  }
  return { ok: true, code: 'OK' };
}

export function readInstallationBaseline(paths) {
  const filePath = installationBaselinePath(paths);
  if (!existsSync(filePath)) {
    return { ok: false, code: 'INSTALLATION_BASELINE_MISSING', filePath };
  }
  try {
    const mode = ownerModeOk(filePath, Boolean(paths && paths.isolated));
    if (!mode.ok) return { ...mode, filePath };
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!parsed || parsed.kind !== S5_INSTALLATION_BASELINE_KIND) {
      return { ok: false, code: 'INSTALLATION_BASELINE_KIND_MISMATCH', filePath };
    }
    if (typeof parsed.sourceCommitSha !== 'string' || !/^[0-9a-f]{40}$/.test(parsed.sourceCommitSha)) {
      return { ok: false, code: 'INSTALLATION_BASELINE_SHA_INVALID', filePath };
    }
    if (typeof parsed.sourceTreeDigest !== 'string' || parsed.sourceTreeDigest.length !== 64) {
      return { ok: false, code: 'INSTALLATION_BASELINE_TREE_DIGEST_INVALID', filePath };
    }
    return {
      ok: true,
      code: 'OK',
      filePath,
      sourceCommitSha: parsed.sourceCommitSha,
      sourceTreeDigest: parsed.sourceTreeDigest,
      installedAtMs: parsed.installedAtMs || null,
    };
  } catch (err) {
    return { ok: false, code: 'INSTALLATION_BASELINE_UNREADABLE', message: err.message, filePath };
  }
}

export function requireLiveInstallationBaseline(paths) {
  if (paths && paths.isolated) {
    const isolated = readInstallationBaseline(paths);
    if (isolated.ok) {
      const integrity = verifyInstalledBaselineIntegrity(paths, isolated);
      if (!integrity.ok) return integrity;
      return isolated;
    }
    return isolated;
  }
  const live = readInstallationBaseline(paths);
  if (!live.ok) return live;
  const integrity = verifyInstalledBaselineIntegrity(paths, live);
  if (!integrity.ok) return integrity;
  return live;
}
