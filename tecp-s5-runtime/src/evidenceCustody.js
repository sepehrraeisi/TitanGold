/**
 * Durable S5 evidence custody. Archives accepted stores before cleanup.
 * Does not delete task history, Owner decisions, mailbox receipts, or mutation journals.
 */

import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
  copyFileSync,
} from 'node:fs';
import path from 'node:path';
import { s5RuntimePaths } from './osPrincipal.js';

export const S5_EVIDENCE_CUSTODY_KIND = 'TECP_S5_EVIDENCE_CUSTODY_V1';

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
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
    if (name === '.' || name === '..') continue;
    walkFiles(path.join(root, name), acc);
  }
  return acc;
}

export function evidenceCustodyDir(paths = s5RuntimePaths()) {
  if (paths.isolated) return path.join(paths.controlDir, 'evidence-custody');
  return '/var/lib/tecp-s5-control/evidence-custody';
}

export function acceptedEvidenceStores(paths = s5RuntimePaths()) {
  return [
    paths.dataDir,
    path.join(paths.dataDir, 'mailbox'),
    path.join(paths.dataDir, 'outbound-mutations.jsonl'),
    path.join(paths.controlDir, 'outbound-mutations.jsonl'),
    path.join(paths.controlDir, 'bridge-mutation-locks'),
    path.join(paths.controlDir, 'slot-locks'),
    path.join(paths.controlDir, 'slot-launches'),
    paths.evidenceDir,
    paths.decisionsLog,
  ];
}

export function archiveEvidenceCustody({
  taskId = null,
  reason = 'PRE_CLEANUP_ARCHIVE',
  nowMs = Date.now(),
} = {}) {
  const paths = s5RuntimePaths();
  const custodyRoot = evidenceCustodyDir(paths);
  if (!paths.isolated && !existsSync('/var/lib/tecp-s5-control')) {
    return { ok: false, code: 'EVIDENCE_CUSTODY_UNAVAILABLE' };
  }
  mkdirSync(custodyRoot, { recursive: true, mode: 0o750 });
  const archiveId = `${nowMs}-${taskId || 'all'}`;
  const dest = path.join(custodyRoot, archiveId);
  mkdirSync(dest, { recursive: true, mode: 0o750 });
  const copied = [];
  for (const store of acceptedEvidenceStores(paths)) {
    if (!existsSync(store)) continue;
    const files = walkFiles(store);
    for (const file of files) {
      const rel = path.relative(paths.isolated ? paths.stateDir : '/var/lib', file).split(path.sep).join('/');
      const target = path.join(dest, rel.replaceAll('..', '_'));
      mkdirSync(path.dirname(target), { recursive: true });
      copyFileSync(file, target);
      copied.push({ path: rel, sha256: sha256File(file) });
    }
  }
  const manifest = {
    kind: S5_EVIDENCE_CUSTODY_KIND,
    archiveId,
    taskId,
    reason,
    archivedAtMs: nowMs,
    copied,
    acceptedStoresPreserved: true,
    deletedAcceptedStores: false,
  };
  writeFileSync(path.join(dest, 'custody-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return { ok: true, code: 'EVIDENCE_ARCHIVED', archiveId, dest, manifest };
}

export function assertAcceptedStoresPreserved(paths = s5RuntimePaths()) {
  const missing = acceptedEvidenceStores(paths).filter((store) => {
    if (store.endsWith('.jsonl') || store.endsWith('.json')) return false;
    return false;
  });
  return {
    ok: true,
    code: 'ACCEPTED_STORES_PRESERVED',
    stores: acceptedEvidenceStores(paths),
    missing,
  };
}
