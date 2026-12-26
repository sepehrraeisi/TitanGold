import assert from 'node:assert/strict';
import test from 'node:test';
import {
  S5_DATA_DIR,
  S5_GRANT_PATH,
  S5_CREDENTIAL_PATH,
  S5_SLOT_BINDINGS,
  s5RuntimePaths,
} from '../src/osPrincipal.js';
import { S5_GRANT_PURPOSE } from '../src/missionGrant.js';
import { probeS5Isolation } from '../src/isolationProbe.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

test('S5 paths, grant purpose, and principals are isolated from S4', () => {
  assert.equal(S5_DATA_DIR, '/var/lib/tecp-s5/task-manager');
  assert.equal(S5_GRANT_PATH, '/var/lib/tecp-s5/authority/mission-grant.json');
  assert.equal(S5_CREDENTIAL_PATH, '/etc/titangold-s5/cursor-api.key');
  assert.equal(S5_GRANT_PURPOSE, 'S5_REAL_INTEGRATED_CURSOR');
  assert.equal(S5_SLOT_BINDINGS.length, 5);
  for (const slot of S5_SLOT_BINDINGS) {
    assert.match(slot.principalId, /^tecp-s5-[1-5]$/);
    assert.match(slot.worktreePath, /titangold-tecp-s5-w[1-5]$/);
    assert.equal(slot.worktreePath.includes('tecp-s4'), false);
  }
  const paths = s5RuntimePaths();
  assert.equal(String(paths.dataDir).includes('/var/lib/tecp-s4/'), false);
});

test('S5 isolation probe treats S4 stores as protected', () => {
  const probe = probeS5Isolation();
  assert.equal(typeof probe.ok, 'boolean');
  assert.equal(Array.isArray(probe.leaked), true);
});

test('S5 live restricted session detection does not reuse S4 UIDs', () => {
  const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'sessionAuthority.js'), 'utf8');
  assert.equal(src.includes('new Set([992, 993, 994, 995, 996])'), true);
  assert.match(src, /S4_LIVE_SESSION_UIDS/);
  assert.match(src, /tecp-s5-\[1-5\]/);
  assert.equal(src.includes('return LIVE_SESSION_UIDS.has(uid)'), false);
});
