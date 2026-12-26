/**
 * Canonical logical repository resource identities.
 * Distinct absolute worktree paths must not hide a conflict over the same file.
 */

import path from 'node:path';

const LOGICAL_PREFIX = 'repo:sepehrraeisi/TitanGold:FILE:';

export function normalizeRelativePath(value) {
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  const trimmed = value.trim().replace(/\\/g, '/');
  if (trimmed.includes('\0') || trimmed.split('/').includes('..')) return null;
  if (trimmed.startsWith('/')) return null;
  return trimmed.replace(/^\.\//, '');
}

export function canonicalFileResource(relativePath) {
  const normalized = normalizeRelativePath(relativePath);
  if (!normalized) return null;
  return `${LOGICAL_PREFIX}${normalized}`;
}

export function toLogicalAllowlist(fileAllowlist, worktreePath = null) {
  if (!Array.isArray(fileAllowlist) || fileAllowlist.length === 0) {
    return { ok: false, code: 'INVALID_FILE_ALLOWLIST', allowlist: null };
  }
  const out = [];
  for (const entry of fileAllowlist) {
    if (typeof entry !== 'string') {
      return { ok: false, code: 'INVALID_FILE_ALLOWLIST', allowlist: null };
    }
    if (entry.startsWith(LOGICAL_PREFIX)) {
      const existing = logicalPathFromCanonical(entry);
      if (!existing || !canonicalFileResource(existing)) {
        return { ok: false, code: 'FORBIDDEN_OR_INVALID_PATH', allowlist: null };
      }
      if (!out.includes(entry)) out.push(entry);
      continue;
    }
    let relative = entry;
    if (path.isAbsolute(entry)) {
      if (!worktreePath) {
        return { ok: false, code: 'ABSOLUTE_PATH_REQUIRES_WORKTREE', allowlist: null };
      }
      const resolved = path.resolve(entry);
      const root = path.resolve(worktreePath);
      if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
        return { ok: false, code: 'PATH_OUTSIDE_BOUND_WORKTREE', allowlist: null };
      }
      relative = path.relative(root, resolved).split(path.sep).join('/');
    }
    const canonical = canonicalFileResource(relative);
    if (!canonical) {
      return { ok: false, code: 'FORBIDDEN_OR_INVALID_PATH', allowlist: null };
    }
    if (!out.includes(canonical)) out.push(canonical);
  }
  return { ok: true, code: 'OK', allowlist: out.sort() };
}

export function logicalPathFromCanonical(resourceKey) {
  if (typeof resourceKey !== 'string' || !resourceKey.startsWith(LOGICAL_PREFIX)) return null;
  return resourceKey.slice(LOGICAL_PREFIX.length);
}
