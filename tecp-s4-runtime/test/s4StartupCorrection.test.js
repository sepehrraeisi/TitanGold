import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchGovernedLocalAgent, reachAgentCreateBoundary, validateAgentCreateArgs, buildAgentCreateArgs } from '../src/launcher.js';
import { closeInheritedSessionFds, isLiveRestrictedSession, readInheritedRootFd } from '../src/sessionAuthority.js';
import { mkdtempSync, openSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { makeIsolatedRoot } from './fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

test('original principals.json live path is not read by the corrected launcher source', () => {
  const launcher = readFileSync(path.join(here, '..', 'src', 'launcher.js'), 'utf8');
  assert.equal(launcher.includes("readFileSync(paths.principalsPath"), false);
  assert.equal(launcher.includes('/etc/titangold-s4/principals.json'), false);
  const wrapper = readFileSync(path.join(here, '..', 'bin', 'tecp-s4-exec'), 'utf8');
  assert.equal(wrapper.includes('TECP_S4_GRANT_FD=4'), true);
  assert.equal(wrapper.includes('TECP_S4_TRUST_PUB_FD=5'), true);
  assert.equal(wrapper.includes('hide_tmpfs /etc/titangold-s4'), true);
  assert.equal(wrapper.includes('hide_tmpfs /var/lib/tecp-s4/authority'), true);
});

test('sdk invocation arguments stay bound to the session worktree and host-compatible sandbox setting', () => {
  const bound = { worktreePath: '/home/ubuntu/worktrees/titangold-tecp-s4-w1' };
  const args = buildAgentCreateArgs({ apiKey: 'test-key-not-a-secret', cwd: bound.worktreePath });
  assert.equal(args.local.sandboxOptions.enabled, false);
  assert.equal(validateAgentCreateArgs(args, bound).ok, true);
  assert.equal(validateAgentCreateArgs({ ...args, local: { ...args.local, cwd: '/tmp' } }, bound).ok, false);
  assert.equal(validateAgentCreateArgs({
    ...args,
    local: { ...args.local, sandboxOptions: { enabled: true } },
  }, bound).code, 'SDK_ARGS_SANDBOX_UNSUPPORTED_ON_HOST');
});

test('operational launcher still refuses to start before explicit operational flag', async () => {
  const result = await launchGovernedLocalAgent({ slot: 1, allowOperationalLaunch: false });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'DENY_OPERATIONAL_LAUNCH_BEFORE_OWNER_GRANT');
  const boundary = await reachAgentCreateBoundary({ slot: 1, allowOperationalLaunch: false });
  assert.equal(boundary.code, 'DENY_OPERATIONAL_LAUNCH_BEFORE_OWNER_GRANT');
});

test('isolated fixture is not treated as a live restricted session', () => {
  makeIsolatedRoot();
  assert.equal(isLiveRestrictedSession(), false);
});

test('live launcher closes inherited authority descriptors before provider execution', () => {
  const launcher = readFileSync(path.join(here, '..', 'src', 'launcher.js'), 'utf8');
  assert.equal(launcher.includes('closeInheritedSessionFds()'), true);
});

test('inherited session descriptors can be closed after the trusted read', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tecp-s4-fd-'));
  const filePath = path.join(dir, 'grant.json');
  writeFileSync(filePath, '{"ok":true}\n', { mode: 0o600 });
  const fd = openSync(filePath, 'r');
  process.env.TECP_S4_GRANT_FD = String(fd);
  const loaded = readInheritedRootFd('TECP_S4_GRANT_FD');
  assert.equal(loaded.ok, false);
  assert.equal(loaded.code, 'DENY_UNTRUSTED_FD_OWNER');
  const closed = closeInheritedSessionFds();
  assert.equal(closed.ok, true);
  assert.equal(closed.closed.includes(fd), true);
  assert.equal(process.env.TECP_S4_GRANT_FD, undefined);
  assert.equal(readInheritedRootFd('TECP_S4_GRANT_FD').code, 'DENY_INHERITED_FD_MISSING');
});
