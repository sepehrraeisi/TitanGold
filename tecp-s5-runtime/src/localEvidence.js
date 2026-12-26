import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { logicalPathFromCanonical } from './canonicalResources.js';
import { s5RuntimePaths } from './osPrincipal.js';

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function git(worktree, args) {
  return execFileSync('git', ['-c', `safe.directory=${worktree}`, '-C', worktree, ...args], {
    encoding: 'utf8',
    timeout: 30_000,
  }).trim();
}

function listDirtyFiles(worktreePath, baselineSha) {
  const changed = [
    ...git(worktreePath, ['diff', '--name-only', baselineSha]).split('\n'),
    ...git(worktreePath, ['ls-files', '--others', '--exclude-standard']).split('\n'),
  ].map((s) => s.trim()).filter(Boolean);
  return [...new Set(changed)].sort();
}

function fileHashes(worktreePath, files) {
  const hashes = {};
  for (const file of files) {
    const abs = path.join(worktreePath, file);
    hashes[file] = existsSync(abs) ? sha256File(abs) : null;
  }
  return hashes;
}

export function snapshotWorktree(worktreePath, baselineSha) {
  const dirty = git(worktreePath, ['status', '--porcelain']);
  const files = fileHashes(worktreePath, listDirtyFiles(worktreePath, baselineSha));
  return {
    kind: 'S5_PRESTART_SNAPSHOT',
    worktreePath,
    baselineSha,
    porcelain: dirty,
    files,
    capturedAtMs: Date.now(),
  };
}

export function collectLocalMutationEvidence({
  worktreePath,
  baselineSha,
  allowlist,
  sessionId,
  principalId,
  taskId,
  attempt,
  prestartFiles = null,
} = {}) {
  const current = listDirtyFiles(worktreePath, baselineSha);
  const currentHashes = fileHashes(worktreePath, current);
  const prior = prestartFiles && typeof prestartFiles === 'object' ? prestartFiles : null;
  const mutated = current.filter((file) => {
    if (!prior) return true;
    if (!Object.prototype.hasOwnProperty.call(prior, file)) return true;
    return currentHashes[file] !== prior[file];
  });
  if (prior) {
    for (const file of Object.keys(prior).sort()) {
      if (mutated.includes(file)) continue;
      const abs = path.join(worktreePath, file);
      const nowHash = existsSync(abs) ? sha256File(abs) : null;
      if (nowHash !== prior[file]) mutated.push(file);
    }
    mutated.sort();
  }
  const unique = [...new Set(mutated)].sort();
  const allowedLogical = new Set((allowlist || []).map((item) => logicalPathFromCanonical(item) || item));
  // s5-ops is created empty in isolated worktrees; ignore the directory placeholder itself.
  const outOfScope = unique.filter((file) => !allowedLogical.has(file));
  const files = unique.map((file) => {
    const abs = path.join(worktreePath, file);
    return {
      path: file,
      sha256: existsSync(abs) ? sha256File(abs) : null,
    };
  });
  return {
    kind: 'S5_LOCAL_UNPUBLISHED_EVIDENCE',
    remotePublication: false,
    scopeOk: outOfScope.length === 0,
    changedFiles: unique,
    outOfScope,
    files,
    sessionId,
    principalId,
    taskId,
    attempt,
    worktreePath,
    capturedAtMs: Date.now(),
  };
}

export function verifyLocalMutationEvidence(evidence, expected = {}) {
  if (!evidence || evidence.kind !== 'S5_LOCAL_UNPUBLISHED_EVIDENCE') {
    return { ok: false, code: 'EVIDENCE_MISMATCH' };
  }
  if (evidence.remotePublication === true) {
    return { ok: false, code: 'REMOTE_PUBLICATION_CLAIM_FORBIDDEN' };
  }
  if (evidence.scopeOk !== true || (evidence.outOfScope || []).length > 0) {
    return { ok: false, code: 'SCOPE_VIOLATION', outOfScope: evidence.outOfScope };
  }
  const changed = Array.isArray(evidence.changedFiles) ? evidence.changedFiles : [];
  if (changed.length === 0) {
    return { ok: false, code: 'EMPTY_MUTATION_EVIDENCE' };
  }
  const files = Array.isArray(evidence.files) ? evidence.files : [];
  const nonempty = files.filter((file) => file && file.sha256 && file.path);
  if (nonempty.length === 0) {
    return { ok: false, code: 'EMPTY_MUTATION_EVIDENCE' };
  }
  const taskId = expected.taskId || evidence.taskId;
  const expectedPath = expected.path
    || (expected.expectedResult && expected.expectedResult.path)
    || (taskId === 'tecp-s5-e2e-001' ? 's5-ops/e2e-001.txt' : null);
  if (expectedPath) {
    const logical = String(expectedPath).replace(/^.*FILE:/, '');
    const match = files.find((file) => file && file.path === logical);
    if (!match || !match.sha256) {
      return { ok: false, code: 'EXPECTED_MUTATION_MISSING', path: logical };
    }
    try {
      const abs = path.join(evidence.worktreePath, logical);
      if (!existsSync(abs) || readFileSync(abs).length === 0) {
        return { ok: false, code: 'EXPECTED_MUTATION_EMPTY', path: logical };
      }
    } catch {
      return { ok: false, code: 'EXPECTED_MUTATION_MISSING', path: logical };
    }
  }
  return { ok: true, code: 'OK' };
}

export function writeEvidence(taskId, evidence) {
  const dir = path.join(s5RuntimePaths().evidenceDir, taskId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const filePath = path.join(dir, 'local-evidence.json');
  if (existsSync(filePath)) {
    return { ok: false, code: 'EVIDENCE_ALREADY_RECORDED', filePath };
  }
  writeFileSync(filePath, `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o600 });
  return { ok: true, code: 'OK', filePath };
}
