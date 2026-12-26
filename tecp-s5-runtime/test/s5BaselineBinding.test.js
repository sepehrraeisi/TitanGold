import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { s5RuntimePaths } from '../src/osPrincipal.js';
import {
  writeInstallationBaseline,
  readInstallationBaseline,
  requireLiveInstallationBaseline,
  installationBaselinePath,
} from '../src/installationBaseline.js';
import { buildFrozenPrestartManifest } from '../src/frozenManifest.js';
import { makeIsolatedRoot } from './fixture.mjs';
import { readFileSync as readSource } from 'node:fs';
import { fileURLToPath } from 'node:url';

test('path listing remains callable when the installation baseline file is absent', () => {
  const previousIsolated = process.env.TECP_S5_ISOLATED_TEST;
  const previousRoot = process.env.TECP_S5_TEST_ROOT;
  delete process.env.TECP_S5_ISOLATED_TEST;
  delete process.env.TECP_S5_TEST_ROOT;
  try {
    const paths = s5RuntimePaths();
    assert.equal(paths.dataDir, '/var/lib/tecp-s5/task-manager');
    assert.equal(paths.isolated, false);
  } finally {
    if (previousIsolated === undefined) delete process.env.TECP_S5_ISOLATED_TEST;
    else process.env.TECP_S5_ISOLATED_TEST = previousIsolated;
    if (previousRoot === undefined) delete process.env.TECP_S5_TEST_ROOT;
    else process.env.TECP_S5_TEST_ROOT = previousRoot;
  }
});

test('live baseline ignores env SHA and fail-closes without the installation file', () => {
  const previous = process.env.TECP_S5_TEST_BASELINE_SHA;
  process.env.TECP_S5_TEST_BASELINE_SHA = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  try {
    const loaded = requireLiveInstallationBaseline({ isolated: false });
    assert.equal(loaded.ok, false);
    assert.equal(loaded.code, 'INSTALLATION_BASELINE_MISSING');
  } finally {
    if (previous === undefined) delete process.env.TECP_S5_TEST_BASELINE_SHA;
    else process.env.TECP_S5_TEST_BASELINE_SHA = previous;
  }
});

test('isolated fixture env remains available only under isolated tmp tests', () => {
  const fixture = makeIsolatedRoot();
  const paths = s5RuntimePaths();
  assert.equal(paths.isolated, true);
  assert.equal(paths.baselineSha, fixture.baseline);
  const written = writeInstallationBaseline({
    filePath: installationBaselinePath(paths),
    sourceCommitSha: fixture.baseline,
    sourceTreeDigest: 'a'.repeat(64),
  });
  assert.equal(written.ok, true);
  const loaded = readInstallationBaseline(paths);
  assert.equal(loaded.ok, true);
  assert.equal(loaded.sourceCommitSha, fixture.baseline);
  const manifest = buildFrozenPrestartManifest();
  assert.equal(manifest.baselineSha, fixture.baseline);
  assert.equal(manifest.sourceTreeDigest, 'a'.repeat(64));
});

test('tampered isolated baseline content fail-closes', () => {
  const fixture = makeIsolatedRoot();
  const paths = s5RuntimePaths();
  const file = installationBaselinePath(paths);
  writeFileSync(file, `${JSON.stringify({ kind: 'WRONG', sourceCommitSha: fixture.baseline })}\n`);
  const loaded = readInstallationBaseline(paths);
  assert.equal(loaded.ok, false);
  writeInstallationBaseline({
    filePath: file,
    sourceCommitSha: fixture.baseline,
    sourceTreeDigest: 'b'.repeat(64),
  });
  chmodSync(file, 0o666);
  const still = readInstallationBaseline(paths);
  assert.equal(still.ok, true);
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(raw.sourceCommitSha, fixture.baseline);
});

test('isolated baseline rejects a stale worktree HEAD', () => {
  const fixture = makeIsolatedRoot();
  const paths = s5RuntimePaths();
  writeInstallationBaseline({
    filePath: installationBaselinePath(paths),
    sourceCommitSha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    sourceTreeDigest: 'a'.repeat(64),
  });
  const loaded = requireLiveInstallationBaseline(paths);
  assert.equal(loaded.ok, false);
  assert.equal(loaded.code, 'STALE_INSTALLATION_BASELINE');
});

test('live wrapper consumes installation baseline before the worktree HEAD check', () => {
  const wrapper = readSource(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'tecp-s5-exec'), 'utf8');
  const baselineRead = wrapper.indexOf('require_root_file "$BASELINE_FILE" BASELINE');
  const headCheck = wrapper.indexOf('TECP_S5_WORKTREE_HEAD_MISMATCH');
  assert.equal(baselineRead > 0, true);
  assert.equal(headCheck > baselineRead, true);
  assert.equal(wrapper.includes('BASELINE=""'), true);
  assert.equal(/HEAD="\$\(git[\s\S]*BASELINE=""/.test(wrapper), false);
});

test('live bridge socket is bound to the provisioning UID group', () => {
  const bridge = readSource(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'tecp-s5-bridge'), 'utf8');
  assert.equal(bridge.includes('pwd.getpwuid(1000)'), true);
  assert.equal(bridge.includes('os.chown(socket_path, 0, provisioning.pw_gid)'), true);
  assert.equal(bridge.includes('os.chmod(socket_path, 0o660)'), true);
  assert.equal(bridge.includes('TECP_S5_BRIDGE_HANDLER_OVERRIDE_FORBIDDEN'), true);
});

test('installer rejects dirty source and starts the committed bridge path', () => {
  const installer = readSource(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'install-s5-isolation.sh'), 'utf8');
  assert.equal(installer.includes('S5_INSTALL_DIRTY_SOURCE'), true);
  assert.equal(installer.includes('/usr/local/sbin/tecp-s5-bridge'), true);
  assert.equal(installer.includes('nohup /usr/local/sbin/tecp-s5-bridge'), true);
  assert.equal(installer.includes('/var/lib/tecp-s5-control/slot-locks'), true);
  assert.equal(installer.includes('/var/lib/tecp-s5-control/slot-launches'), true);
});
