import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { makeIsolatedRoot, freezeAndSign, logical } from './fixture.mjs';
import { writeInstallationBaseline, installationBaselinePath } from '../src/installationBaseline.js';
import { s5RuntimePaths } from '../src/osPrincipal.js';
import { createS5ProductOrchestrator } from '../../tecp-task-manager/src/taskManager.js';
import { verifyLocalMutationEvidence } from '../src/localEvidence.js';
import { buildSessionInstruction, verifySessionInstruction, sessionInstructionPath } from '../src/sessionInstruction.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const SLOT_USER = 'tecp-s5-1';
const SLOT_GROUP = 'tecp-s5';
const EVIDENCE_DIR = '/tmp/s5-impl-20261226';
const SESSION_TOKEN = 'isolated-owner-session';

function sudoAvailable() {
  return spawnSync('sudo', ['-n', 'true'], { encoding: 'utf8' }).status === 0;
}

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', ...opts });
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function bridgeCall(socketPath, request, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let buf = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('bridge timeout'));
    }, timeoutMs);
    socket.on('connect', () => socket.write(`${JSON.stringify({ requestId: `c11-${Date.now()}-${Math.random()}`, ...request })}\n`));
    socket.on('data', (chunk) => { buf += chunk.toString('utf8'); });
    socket.on('end', () => {
      clearTimeout(timer);
      try { resolve(JSON.parse(buf.split('\n')[0] || '{}')); } catch (err) { reject(err); }
    });
    socket.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function startOwnerSessionVerifier() {
  const server = createServer((req, res) => {
    const auth = String(req.headers.authorization || '');
    if (auth !== `Bearer ${SESSION_TOKEN}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, code: 'UNAUTHENTICATED' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      ok: true,
      ownerUserId: 'owner-42',
      role: 'admin',
      sessionValid: true,
      authorityClass: 'AUTHENTICATED_OWNER_DECISION',
    }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/session/owner`,
    server,
    close: () => server.close(),
  };
}

async function startMockApis(spec) {
  const specs = Array.isArray(spec) ? spec : [spec];
  const issues = specs.map((row, index) => ({
    id: 9001 + index,
    number: 11 + index,
    body: JSON.stringify(row),
    title: 'public task',
    user: { login: 'sepehrraeisi' },
    html_url: `https://github.com/sepehrraeisi/TitanGold/issues/${11 + index}`,
    created_at: '2026-12-26T00:00:00Z',
    updated_at: '2026-12-26T00:00:00Z',
  }));
  const linear = [];
  const comments = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    if (String(req.url || '').startsWith('/repos/sepehrraeisi/TitanGold/issues') && req.method === 'GET') {
      const numbered = String(req.url).match(/\/issues\/(\d+)(?:\?|$)/);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (numbered) {
        const found = issues.find((row) => Number(row.number) === Number(numbered[1]));
        res.end(JSON.stringify(found || {}));
        return;
      }
      res.end(JSON.stringify(issues));
      return;
    }
    if (String(req.url || '').includes('/comments') && req.method === 'POST') {
      comments.push(JSON.parse(body || '{}'));
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: comments.length }));
      return;
    }
    if (req.url === '/graphql' && req.method === 'POST') {
      const parsed = JSON.parse(body || '{}');
      if (String(parsed.query || '').includes('searchIssues')) {
        const term = parsed.variables && parsed.variables.term;
        const found = linear.filter((row) => row.marker === term).map((row) => ({
          id: row.id,
          identifier: row.id,
          url: row.url,
          title: row.marker,
          description: row.marker,
          team: { id: 'team-1' },
          project: { id: 'project-1' },
        }));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: { searchIssues: { nodes: found } } }));
        return;
      }
      const issue = {
        id: `lin-${linear.length + 1}`,
        url: `https://linear.example/${linear.length + 1}`,
        marker: 'TECP-TASK:tecp-s5-e2e-001',
      };
      linear.push(issue);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: { issueCreate: { success: true, issue } } }));
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, githubBase: base, linearBase: base, comments };
}

function sudoEnv(env) {
  const args = ['-n', 'env'];
  for (const [key, value] of Object.entries(env)) {
    if (value == null) continue;
    args.push(`${key}=${value}`);
  }
  return args;
}

function drainChild(child) {
  if (!child) return;
  if (child.stdout) child.stdout.resume();
  if (child.stderr) child.stderr.resume();
}

function releaseChild(child) {
  if (!child) return;
  try { if (child.stdout) child.stdout.destroy(); } catch { /* ignore */ }
  try { if (child.stderr) child.stderr.destroy(); } catch { /* ignore */ }
  try { child.kill('SIGTERM'); } catch { /* ignore */ }
}

function closeServer(server) {
  return new Promise((resolve) => {
    if (!server) {
      resolve();
      return;
    }
    server.close(() => resolve());
    setTimeout(resolve, 500);
  });
}

function killIsolatedFixtureProcesses(root) {
  const self = String(process.pid);
  // After isolated launch, detached session argv no longer contains the fixture
  // root. Bind by cwd/environ/root path, then kill that process group only when
  // the group is not the test-runner group.
  const scanner = `
import os, signal, sys, time
root = os.path.realpath(sys.argv[1])
self_pid = int(sys.argv[2])
try:
    runner_pgid = os.getpgid(self_pid)
except Exception:
    runner_pgid = None
tokens = ('run-session', 'tecp-s5-exec', 'brokerServer.py', 'tecp-s5-bridge', 'runuser', 'cli.js')

def read_cmd(pid):
    try:
        return open(f'/proc/{pid}/cmdline', 'rb').read().replace(b'\\x00', b' ').decode('utf-8', 'replace')
    except Exception:
        return ''

def read_env(pid):
    out = {}
    try:
        data = open(f'/proc/{pid}/environ', 'rb').read().split(b'\\x00')
    except Exception:
        return out
    for item in data:
        if b'=' not in item:
            continue
        key, value = item.split(b'=', 1)
        out[key.decode('utf-8', 'replace')] = value.decode('utf-8', 'replace')
    return out

def read_cwd(pid):
    try:
        return os.path.realpath(os.readlink(f'/proc/{pid}/cwd'))
    except Exception:
        return ''

def bound(pid, cmd, env, cwd):
    test_root = env.get('TECP_S5_TEST_ROOT', '')
    if test_root:
        try:
            if os.path.realpath(test_root) == root:
                return True
        except Exception:
            pass
    if cwd == root or cwd.startswith(root + os.sep):
        return True
    return root in cmd

for round_i in range(8):
    signaled = 0
    sig = signal.SIGTERM if round_i < 4 else signal.SIGKILL
    for name in os.listdir('/proc'):
        if not name.isdigit():
            continue
        pid = int(name)
        if pid in (self_pid, os.getpid()):
            continue
        cmd = read_cmd(pid)
        env = read_env(pid)
        cwd = read_cwd(pid)
        if not bound(pid, cmd, env, cwd):
            continue
        session_like = any(token in cmd for token in tokens) or env.get('TECP_S5_ISOLATED_TEST') == '1'
        if not session_like:
            continue
        try:
            pgid = os.getpgid(pid)
        except Exception:
            continue
        try:
            os.kill(pid, sig)
            signaled += 1
        except Exception:
            pass
        if pgid and pgid > 1 and pgid != runner_pgid and pgid != os.getpgid(os.getpid()):
            try:
                os.kill(-pgid, sig)
            except Exception:
                pass
    if signaled == 0:
        break
    time.sleep(0.05)
`;
  spawnSync('sudo', ['-n', 'python3', '-c', scanner, root, self], { encoding: 'utf8' });
}

test('C11-C13 production-equivalent cross-principal product reachability', { timeout: 180000 }, async (t) => {
  if (!sudoAvailable()) {
    t.skip('sudo -n is required for distinct OS principals');
    return;
  }
  if (process.getuid() !== 1000) {
    t.skip('Control Center principal UID 1000 is required');
    return;
  }

  mkdirSync(EVIDENCE_DIR, { recursive: true });
  const evidence = {
    kind: 'S5_C11_CROSS_PRINCIPAL_EVIDENCE',
    startedAt: new Date().toISOString(),
    principals: {},
    denials: [],
    observations: [],
    productPath: {},
    simulatedExternalBoundaries: ['github-http', 'linear-graphql', 'owner-session-http', 'provider-create'],
    actualCrossPrincipal: [],
  };
  let createdSlotUser = false;
  let createdGroup = false;
  let bridge = null;
  let broker = null;
  let mock = null;
  let sessionVerifier = null;
  let fixture = null;

  try {
    try {
      run('getent', ['group', SLOT_GROUP]);
    } catch {
      run('sudo', ['-n', 'groupadd', '--system', SLOT_GROUP]);
      createdGroup = true;
    }
    try {
      run('id', [SLOT_USER]);
    } catch {
      run('sudo', ['-n', 'useradd', '--system', '--no-create-home', '--gid', SLOT_GROUP, '--shell', '/usr/sbin/nologin', SLOT_USER]);
      createdSlotUser = true;
    }
    const slotUid = Number(run('id', ['-u', SLOT_USER]).trim());
    const ccUid = 1000;
    const ccUser = os.userInfo().username;
    evidence.principals = {
      root: 0,
      controlCenter: ccUid,
      controlCenterUser: ccUser,
      slot: slotUid,
      slotUser: SLOT_USER,
      testController: process.getuid(),
    };
    assert.notEqual(slotUid, ccUid);
    assert.notEqual(slotUid, 0);
    evidence.actualCrossPrincipal.push('DISTINCT_SLOT_UID');

    fixture = makeIsolatedRoot();
    fixture.slots[0].principalUid = slotUid;
    writeFileSync(path.join(fixture.root, 'control', 'principals.json'), `${JSON.stringify({ slots: fixture.slots }, null, 2)}\n`);
    const spec = {
      taskId: 'tecp-s5-e2e-001',
      goal: 'Write independent marker s5-ops/e2e-001.txt',
      baseSha: fixture.baseline,
      fileAllowlist: ['s5-ops/e2e-001.txt'],
      expectedResult: { kind: 'NON_EMPTY_FILE_MUTATION', path: 's5-ops/e2e-001.txt' },
      repository: 'sepehrraeisi/TitanGold',
      ownerActorId: 'owner-s5',
    };
    writeFileSync(path.join(fixture.root, 'wrapper', 'tecp-s5-exec'), `#!/bin/bash
set -euo pipefail
if [[ "$(id -u)" -ne 0 ]]; then
  echo "TECP_S5_EXEC_REQUIRES_ROOT_WRAPPER" >&2
  exit 2
fi
SLOT="\${1:-}"
ROOT="${fixture.root}"
PRINCIPAL="tecp-s5-\${SLOT}"
TASK_ID=""
shift || true
while [[ $# -gt 0 ]]; do
  if [[ "$1" == "--task-id" ]]; then TASK_ID="$2"; shift 2; continue; fi
  shift
done
if [[ -z "$TASK_ID" ]]; then
  echo "TECP_S5_TASK_REQUIRED" >&2
  exit 2
fi
exec 3<"$ROOT/control/cursor-api.key"
exec 4<"$ROOT/authority/mission-grant.json"
exec 5<"$ROOT/control/test-owner.pub.pem"
exec 6<"$ROOT/control/test-kid.txt"
exec 7<"$ROOT/control/principals.json"
exec 8<"$ROOT/control/revoked.jti.log"
exec 9<"$ROOT/control/consumed.jti.log"
exec 10<"$ROOT/control/frozen-prestart-manifest.json"
exec 11<"$ROOT/control/session-instructions/\${TASK_ID}.json"
exec /usr/sbin/runuser -u "$PRINCIPAL" -- /usr/bin/env -i \\
  PATH="/usr/bin:/bin" \\
  HOME="/tmp" \\
  USER="$PRINCIPAL" \\
  LOGNAME="$PRINCIPAL" \\
  TECP_S5_ISOLATED_TEST=1 \\
  TECP_S5_TEST_ROOT="$ROOT" \\
  TECP_S5_TEST_BASELINE_SHA="${fixture.baseline}" \\
  TECP_S5_SOCKET="$ROOT/broker.sock" \\
  TECP_S5_CREDENTIAL_FD=3 \\
  TECP_S5_GRANT_FD=4 \\
  TECP_S5_TRUST_PUB_FD=5 \\
  TECP_S5_TRUST_KID_FD=6 \\
  TECP_S5_PRINCIPALS_FD=7 \\
  TECP_S5_REVOKED_FD=8 \\
  TECP_S5_CONSUMED_FD=9 \\
  TECP_S5_FREEZE_FD=10 \\
  TECP_S5_INSTRUCTION_FD=11 \\
  TECP_S5_PROVIDER_SUBSTITUTE=1 \\
  TECP_S5_CHECKSUM_ROUNDS=16 \\
  TECP_S5_TASK_OUTPUT=s5-ops/e2e-001.txt \\
  TECP_S5_NODE="${process.execPath}" \\
  "${process.execPath}" "${path.join(repoRoot, 'tecp-s5-runtime', 'src', 'cli.js')}" \\
  run-session --slot "$SLOT" --task-id "$TASK_ID" --operational true
`);
    run('chmod', ['0755', path.join(fixture.root, 'wrapper', 'tecp-s5-exec')]);
    writeInstallationBaseline({
      filePath: installationBaselinePath(s5RuntimePaths()),
      sourceCommitSha: fixture.baseline,
      sourceTreeDigest: 'c'.repeat(64),
    });
    freezeAndSign(fixture, [{ taskId: spec.taskId, fileAllowlist: [logical('s5-ops/e2e-001.txt')] }]);
    writeFileSync(path.join(fixture.root, 'control', 'consumed.jti.log'), '');
    writeFileSync(path.join(fixture.root, 'control', 'revoked.jti.log'), '');
    writeFileSync(path.join(fixture.root, 'control', 'github-issues.token'), 'isolated-github-token\n', { mode: 0o600 });
    writeFileSync(path.join(fixture.root, 'control', 'linear-api.key'), 'isolated-linear-key\n', { mode: 0o600 });
    writeFileSync(path.join(fixture.root, 'control', 'owner-user-id'), 'owner-42\n');

    sessionVerifier = await startOwnerSessionVerifier();
    writeFileSync(path.join(fixture.root, 'control', 'control-center-endpoint'), `${sessionVerifier.url}\n`);
    mock = await startMockApis(spec);

    run('sudo', ['-n', 'chown', '-R', 'root:root', fixture.root]);
    // Traverse-only root lets UID 1000 reach the bridge socket without reading stores.
    run('sudo', ['-n', 'chmod', '0711', fixture.root]);
    run('sudo', ['-n', 'chmod', '0700', path.join(fixture.root, 'authority'), path.join(fixture.root, 'task-manager')]);
    // Traverse-only control lets the isolated slot read nonsecret trust/principals.
    // Protected grant verification still reads those files unless the session is live-restricted.
    run('sudo', ['-n', 'chmod', '0711', path.join(fixture.root, 'control')]);
    run('sudo', ['-n', 'chmod', '0600',
      path.join(fixture.root, 'authority', 'mission-grant.json'),
      path.join(fixture.root, 'control', 'consumed.jti.log'),
      path.join(fixture.root, 'control', 'revoked.jti.log'),
      path.join(fixture.root, 'control', 'github-issues.token'),
      path.join(fixture.root, 'control', 'linear-api.key'),
      path.join(fixture.root, 'control', 'cursor-api.key'),
      path.join(fixture.root, 'control', 'frozen-prestart-manifest.json'),
    ]);
    run('sudo', ['-n', 'chmod', '0644',
      path.join(fixture.root, 'control', 'test-owner.pub.pem'),
      path.join(fixture.root, 'control', 'test-kid.txt'),
      path.join(fixture.root, 'control', 'principals.json'),
    ]);
    run('sudo', ['-n', 'chmod', '0755', path.join(fixture.root, 'wrapper', 'tecp-s5-exec')]);
    run('sudo', ['-n', 'chown', '-R', `${SLOT_USER}:${SLOT_GROUP}`, path.join(fixture.root, 'w1')]);
    run('sudo', ['-n', 'chmod', '0700', path.join(fixture.root, 'w1')]);

    const grantMode = run('sudo', ['-n', 'stat', '-c', '%U %a', path.join(fixture.root, 'authority', 'mission-grant.json')]).trim();
    assert.equal(grantMode, 'root 600');
    const ccReadGrant = spawnSync('cat', [path.join(fixture.root, 'authority', 'mission-grant.json')], { encoding: 'utf8' });
    assert.notEqual(ccReadGrant.status, 0);
    evidence.denials.push('UID_1000_CANNOT_READ_GRANT');
    const ccReadJti = spawnSync('cat', [path.join(fixture.root, 'control', 'consumed.jti.log')], { encoding: 'utf8' });
    assert.notEqual(ccReadJti.status, 0);
    evidence.denials.push('UID_1000_CANNOT_READ_JTI');
    const slotReadStore = spawnSync('sudo', ['-n', '-u', SLOT_USER, 'ls', path.join(fixture.root, 'task-manager')], { encoding: 'utf8' });
    assert.notEqual(slotReadStore.status, 0);
    evidence.denials.push('SLOT_CANNOT_READ_TASK_MANAGER');
    evidence.actualCrossPrincipal.push('ROOT_CUSTODY_MODES');

    const socketPath = path.join(fixture.root, 'bridge.sock');
    const bridgeEnv = {
      PATH: process.env.PATH,
      TECP_S5_ISOLATED_TEST: '1',
      TECP_S5_TEST_ROOT: fixture.root,
      TECP_S5_TEST_BASELINE_SHA: fixture.baseline,
      TECP_S5_BRIDGE_SOCKET: socketPath,
      TECP_S5_BRIDGE_HANDLER: path.join(here, '..', 'src', 'externalBridgeBroker.js'),
      TECP_S5_TASK_MANAGER_DATA_DIR: path.join(fixture.root, 'task-manager'),
      TECP_S5_NODE: process.execPath,
      TECP_S5_GITHUB_API_BASE: mock.githubBase,
      TECP_S5_LINEAR_API_BASE: mock.linearBase,
      TECP_S5_OWNER_SESSION_VERIFY_URL: sessionVerifier.url,
      TECP_S5_OWNER_SESSION_TOKEN: SESSION_TOKEN,
      TECP_MAILBOX_ALLOWLISTED_AUTHORS: 'sepehrraeisi',
      TECP_OWNER_USER_ID: 'owner-42',
      TECP_LINEAR_TEAM_ID: 'team-1',
      TECP_LINEAR_PROJECT_ID: 'project-1',
      TECP_S5_PROVIDER_SUBSTITUTE: '1',
      TECP_S5_CHECKSUM_ROUNDS: '16',
      TECP_S5_TASK_OUTPUT: 's5-ops/e2e-001.txt',
      TECP_S5_SOCKET: path.join(fixture.root, 'broker.sock'),
      TECP_S5_COORDINATOR: path.join(repoRoot, 'tecp-s5-runtime', 'src', 'coordinatorCli.js'),
    };
    broker = spawn('sudo', [...sudoEnv(bridgeEnv), 'python3', path.join(repoRoot, 'tecp-s5-runtime', 'src', 'brokerServer.py')], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    drainChild(broker);
    for (let i = 0; i < 80; i += 1) {
      const present = spawnSync('sudo', ['-n', 'test', '-S', path.join(fixture.root, 'broker.sock')]);
      if (present.status === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(spawnSync('sudo', ['-n', 'test', '-S', path.join(fixture.root, 'broker.sock')]).status, 0, 'isolated root broker socket');
    bridge = spawn('sudo', [...sudoEnv(bridgeEnv), 'python3', path.join(repoRoot, 'tecp-s5-runtime', 'bin', 'tecp-s5-bridge')], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    drainChild(bridge);
    for (let i = 0; i < 80; i += 1) {
      const present = spawnSync('sudo', ['-n', 'test', '-S', socketPath]);
      if (present.status === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(spawnSync('sudo', ['-n', 'test', '-S', socketPath]).status, 0, 'isolated root bridge socket');
    const socketOwner = run('sudo', ['-n', 'stat', '-c', '%U %a', socketPath]).trim();
    evidence.observations.push({ socketOwner });

    const uid1000Observe = spawnSync(process.execPath, ['-e', `
      import net from 'node:net';
      const socket = net.createConnection(${JSON.stringify(socketPath)});
      let buf = '';
      socket.on('connect', () => socket.write(JSON.stringify({ op: 'OBSERVE', requestId: 'c11-obs-1000' }) + '\\n'));
      socket.on('data', (c) => { buf += c.toString('utf8'); });
      socket.on('end', () => { process.stdout.write(buf); });
    `], { encoding: 'utf8', timeout: 10000 });
    const uid1000Body = JSON.parse(String(uid1000Observe.stdout || '{}').split('\n')[0] || '{}');
    assert.equal(uid1000Body.ok, true, uid1000Observe.stdout || uid1000Observe.stderr);
    evidence.observations.push({ uid1000Observe: uid1000Body.code || 'OK' });
    evidence.actualCrossPrincipal.push('UID_1000_BRIDGE_OBSERVE');

    const slotBridge = spawnSync('sudo', ['-n', '-u', SLOT_USER, process.execPath, '-e', `
      import net from 'node:net';
      const socket = net.createConnection(${JSON.stringify(socketPath)});
      socket.on('connect', () => socket.write(JSON.stringify({ op: 'OBSERVE', requestId: 'c11-obs-slot' }) + '\\n'));
      socket.on('data', (c) => { process.stdout.write(c); socket.end(); });
      socket.on('error', (err) => { process.stdout.write(JSON.stringify({ ok: false, code: err.code })); });
    `], { encoding: 'utf8', timeout: 10000 });
    const slotRaw = String(slotBridge.stdout || slotBridge.stderr || '{}').split('\n')[0] || '{}';
    let slotBody = {};
    try { slotBody = JSON.parse(slotRaw); } catch { slotBody = { ok: false, code: slotBridge.status === 0 ? 'UNKNOWN' : 'EACCES' }; }
    assert.equal(slotBody.ok, false);
    assert.equal(['BRIDGE_CALLER_UNAUTHORIZED', 'EACCES'].includes(slotBody.code), true, slotRaw);
    evidence.denials.push(`SLOT_BRIDGE_UNAUTHORIZED:${slotBody.code}`);
    evidence.actualCrossPrincipal.push('SLOT_PEERCRED_DENIAL');

    const verified = await bridgeCall(socketPath, { op: 'VERIFY_AUTHORITY' });
    assert.equal(verified.ok, true, verified.code);
    assert.equal(verified.grantId, 's5-jti-test-001');
    assert.equal(Object.prototype.hasOwnProperty.call(verified, 'signature'), false);
    assert.equal(JSON.stringify(verified).includes('BEGIN'), false);
    evidence.productPath.verifyAuthority = verified.code;

    const env = {
      ...process.env,
      ...bridgeEnv,
      TECP_S5_OWNER_SESSION_TOKEN: SESSION_TOKEN,
    };
    delete env.TECP_S5_OFFLINE_FIXTURE;
    const previous = { ...process.env };
    Object.assign(process.env, env);
    try {
      const orchestrator = createS5ProductOrchestrator({
        dataDir: path.join(fixture.root, 'task-manager'),
        env,
      });
      const localStore = spawnSync('ls', [path.join(fixture.root, 'task-manager')], { encoding: 'utf8' });
      assert.notEqual(localStore.status, 0);
      evidence.denials.push('UID_1000_CANNOT_OPEN_ROOT_STORE');

      const polled = await orchestrator.pollMailbox();
      assert.equal(polled.ok, true, JSON.stringify(polled));
      assert.equal(polled.ingested[0] && polled.ingested[0].task && polled.ingested[0].task.taskId, spec.taskId, JSON.stringify(polled.ingested));
      evidence.productPath.poll = polled.code || 'OK';

      const premature = await orchestrator.correlateExternalIssues({
        taskId: spec.taskId,
        ownerDecision: { ok: true, decisionId: 'd-live' },
      });
      assert.equal(premature.ok, false);

      const authorized = await orchestrator.authorizeOwnerExecution({
        requestId: 'gh-11',
        taskId: spec.taskId,
        ownerDecision: {
          ok: true,
          decisionId: 'd-live',
          action: 'AUTHORIZE',
          authorityClass: 'AUTHENTICATED_OWNER_DECISION',
          ownerUserId: 'owner-42',
        },
      });
      assert.equal(authorized.ok, true, authorized.code);
      evidence.productPath.authorize = authorized.code;

      const correlated = await orchestrator.correlateExternalIssues({
        taskId: spec.taskId,
        ownerDecision: { ok: true, decisionId: 'd-live', action: 'CORRELATE' },
      });
      assert.equal(correlated.ok, true, correlated.code);
      assert.equal(correlated.task.githubCorrelation.externalId, '9001');
      evidence.productPath.correlate = correlated.code;

      const prioritized = await orchestrator.setTaskPriority({
        taskId: spec.taskId,
        priority: 7,
        ownerDecision: {
          ok: true,
          decisionId: 'd-live',
          action: 'SET_PRIORITY',
          authorityClass: 'AUTHENTICATED_OWNER_DECISION',
          ownerUserId: 'owner-42',
        },
      });
      assert.equal(prioritized.ok, true, prioritized.code);
      evidence.productPath.priority = prioritized.code || 'OK';

      const observed = await orchestrator.observe();
      assert.equal(observed.ok, true, observed.code);
      assert.equal(observed.liveBridgeEstablished, true);
      evidence.productPath.observe = observed.code;

      const dispatchStartedAt = Date.now();
      const dispatched = await orchestrator.dispatchRuntime({
        taskId: spec.taskId,
        ownerDecision: { ok: true, decisionId: 'd-live', action: 'DISPATCH' },
      });
      assert.notEqual(dispatched.code, 'DISPATCH_REQUIRES_SLOT_SESSION');
      assert.equal(dispatched.launch && dispatched.launch.invocationBoundaryReached, true, JSON.stringify(dispatched));
      assert.notEqual(dispatched.launch && dispatched.launch.code, 'SLOT_LAUNCH_FAILED', JSON.stringify(dispatched.launch));
      assert.equal(dispatched.launch && dispatched.launch.code, 'SLOT_PROCESS_STARTED', JSON.stringify(dispatched.launch));
      assert.equal(typeof (dispatched.launch && dispatched.launch.requestId), 'string');
      assert.equal(dispatched.launch.sessionEstablished, false);
      assert.equal(Date.now() - dispatchStartedAt < 15000, true);
      const launchAtAck = JSON.parse(run('sudo', ['-n', 'cat', path.join(fixture.root, 'control', 'slot-launches', `${spec.taskId}.json`)]));
      assert.equal(['PROCESS_STARTED', 'SESSION_ESTABLISHED', 'RUNNING', 'PROCESS_EXITED'].includes(launchAtAck.state), true, JSON.stringify(launchAtAck));
      assert.equal(launchAtAck.requestId, dispatched.launch.requestId);
      evidence.productPath.dispatch = dispatched.launch && dispatched.launch.code;

      let unpublished = null;
      for (let i = 0; i < 80; i += 1) {
        const observedAfter = await orchestrator.observe();
        unpublished = observedAfter && observedAfter.projection && Array.isArray(observedAfter.projection.tasks)
          ? observedAfter.projection.tasks.find((row) => row.taskId === spec.taskId)
          : null;
        if (unpublished && unpublished.status === 'LOCAL_UNPUBLISHED_VERIFIED') break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      const launchAfter = run('sudo', ['-n', 'cat', path.join(fixture.root, 'control', 'slot-launches', `${spec.taskId}.json`)]);
      assert.equal(unpublished && unpublished.status, 'LOCAL_UNPUBLISHED_VERIFIED', `${JSON.stringify(unpublished)} launch=${launchAfter}`);
      evidence.productPath.complete = unpublished.status;
      const mutation = run('sudo', ['-n', '-u', SLOT_USER, 'cat', path.join(fixture.root, 'w1', 's5-ops', 'e2e-001.txt')]);
      assert.equal(mutation.trim().length > 0, true);
      evidence.productPath.expectedMutation = 's5-ops/e2e-001.txt';

      const duplicate = await orchestrator.dispatchRuntime({
        taskId: spec.taskId,
        ownerDecision: { ok: true, decisionId: 'd-live', action: 'DISPATCH' },
      });
      assert.equal(duplicate.ok, false);
      evidence.productPath.duplicate = duplicate.code || 'DUPLICATE_DISPATCH_REJECTED';
      evidence.denials.push(duplicate.code || 'DUPLICATE_DISPATCH_REJECTED');

      const accepted = await orchestrator.acceptOwnerResult({
        taskId: spec.taskId,
        ownerDecision: {
          ok: true,
          decisionId: 'd-accept',
          action: 'ACCEPT',
          authorityClass: 'AUTHENTICATED_OWNER_DECISION',
          ownerUserId: 'owner-42',
        },
      });
      assert.equal(accepted.ok, true, accepted.code);
      evidence.productPath.accept = accepted.code;

      const delivered = await orchestrator.deliverMailboxResult({
        taskId: spec.taskId,
        ownerDecision: {
          ok: true,
          decisionId: 'd-deliver',
          action: 'DELIVER',
          authorityClass: 'AUTHENTICATED_OWNER_DECISION',
          ownerUserId: 'owner-42',
        },
      });
      assert.equal(delivered.ok, true, delivered.code);
      evidence.productPath.deliver = delivered.code;

      const recovered = await orchestrator.recoverTask({
        taskId: spec.taskId,
        ownerDecision: {
          ok: true,
          decisionId: 'd-recover',
          action: 'RECOVER',
          authorityClass: 'AUTHENTICATED_OWNER_DECISION',
          ownerUserId: 'owner-42',
        },
        reason: 'C11_RECOVERY_ARCHIVE',
      });
      evidence.productPath.recover = recovered.code || (recovered.ok ? 'OK' : 'RECOVER_DENIED');
      const custody = run('sudo', ['-n', 'bash', '-lc', `ls ${JSON.stringify(path.join(fixture.root, 'control', 'evidence-custody'))}`]);
      assert.equal(custody.trim().length > 0, true);
      evidence.productPath.archive = 'EVIDENCE_ARCHIVED';
      const localStoreAfter = spawnSync('ls', [path.join(fixture.root, 'task-manager')], { encoding: 'utf8' });
      assert.notEqual(localStoreAfter.status, 0);

      const instructionPath = sessionInstructionPath(spec.taskId);
      const instructionJson = run('sudo', ['-n', 'cat', instructionPath]);
      const instruction = JSON.parse(instructionJson);
      assert.equal(instruction.taskId, spec.taskId);
      assert.equal(instruction.expectedResult.path, 's5-ops/e2e-001.txt');
      const substituted = verifySessionInstruction({ ...instruction, taskId: 'other-task' }, { taskId: spec.taskId });
      assert.equal(substituted.ok, false);
      evidence.productPath.instructionDigest = instruction.digest;
      evidence.denials.push('INSTRUCTION_SUBSTITUTION_REJECTED');

      const launchRecord = JSON.parse(run('sudo', ['-n', 'cat', path.join(fixture.root, 'control', 'slot-launches', `${spec.taskId}.json`)]));
      assert.equal(launchRecord.instructionDigest, instruction.digest);
      assert.equal(typeof launchRecord.requestId, 'string');
      assert.equal(typeof launchRecord.grantJti, 'string');
      assert.equal(typeof launchRecord.fencingToken, 'string');
      evidence.productPath.launchInstructionBound = true;
    } finally {
      for (const key of Object.keys(env)) {
        if (!(key in previous)) delete process.env[key];
      }
      Object.assign(process.env, previous);
    }

    const empty = verifyLocalMutationEvidence({
      kind: 'S5_LOCAL_UNPUBLISHED_EVIDENCE',
      remotePublication: false,
      scopeOk: true,
      changedFiles: [],
      outOfScope: [],
      files: [],
      taskId: spec.taskId,
      worktreePath: path.join(fixture.root, 'w1'),
    });
    assert.equal(empty.code, 'EMPTY_MUTATION_EVIDENCE');
    evidence.denials.push('EMPTY_MUTATION_EVIDENCE');

    const wrapperDenied = spawnSync(path.join(here, '..', 'bin', 'tecp-s5-exec'), ['1', '--task-id', spec.taskId], { encoding: 'utf8' });
    assert.notEqual(wrapperDenied.status, 0);
    assert.match(String(wrapperDenied.stderr || ''), /TECP_S5_EXEC_REQUIRES_ROOT_WRAPPER/);
    evidence.denials.push('WRAPPER_REQUIRES_ROOT');
    evidence.actualCrossPrincipal.push('REAL_WRAPPER_ROOT_BOUNDARY');

    const slotWrapper = spawnSync('sudo', ['-n', '-u', SLOT_USER, path.join(here, '..', 'bin', 'tecp-s5-exec'), '1'], { encoding: 'utf8' });
    assert.notEqual(slotWrapper.status, 0);
    evidence.denials.push('SLOT_CANNOT_RUN_WRAPPER');

    run('sudo', ['-n', 'bash', '-lc', `printf 'not a valid jti!!!\\n' > ${path.join(fixture.root, 'control', 'consumed.jti.log')}`]);
    const malformedVerify = await bridgeCall(socketPath, { op: 'VERIFY_AUTHORITY', requestId: 'c11-malformed-jti' });
    assert.equal(malformedVerify.ok, false);
    evidence.denials.push(malformedVerify.code || 'JTI_LOG_MALFORMED');

    const built = buildSessionInstruction({
      taskId: spec.taskId,
      goal: spec.goal,
      repository: spec.repository,
      baseSha: spec.baseSha,
      fileAllowlist: spec.fileAllowlist,
      expectedResult: spec.expectedResult,
      mailboxBodySha256: 'd'.repeat(64),
    });
    assert.equal(built.ok, true);
    const replay = verifySessionInstruction(built.instruction, { digest: '0'.repeat(64) });
    assert.equal(replay.ok, false);
    evidence.denials.push('INSTRUCTION_DIGEST_REPLAY_REJECTED');

    evidence.finishedAt = new Date().toISOString();
    evidence.ok = true;
    const evidencePath = path.join(EVIDENCE_DIR, 'c11-cross-principal-evidence.json');
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
    writeFileSync(path.join(EVIDENCE_DIR, 'c11-cross-principal-evidence.sha256'), `${sha256File(evidencePath)}\n`);
    assert.equal(evidence.denials.includes('UID_1000_CANNOT_READ_GRANT'), true);
    assert.equal(evidence.actualCrossPrincipal.includes('SLOT_PEERCRED_DENIAL'), true);
  } finally {
    releaseChild(broker);
    releaseChild(bridge);
    if (fixture) {
      try {
        for (const socketPath of [path.join(fixture.root, 'bridge.sock'), path.join(fixture.root, 'broker.sock')]) {
          const listed = spawnSync('sudo', ['-n', 'bash', '-lc', `lsof -t ${JSON.stringify(socketPath)} || true`], { encoding: 'utf8' });
          for (const pid of String(listed.stdout || '').trim().split(/\s+/).filter(Boolean)) {
            if (pid === String(process.pid)) continue;
            try { run('sudo', ['-n', 'kill', pid]); } catch { /* already exited */ }
          }
        }
        killIsolatedFixtureProcesses(fixture.root);
        await new Promise((resolve) => setTimeout(resolve, 200));
        killIsolatedFixtureProcesses(fixture.root);
      } catch { /* none */ }
    }
    if (mock) await closeServer(mock.server);
    if (sessionVerifier) await closeServer(sessionVerifier.server);
    if (fixture) {
      try { run('sudo', ['-n', 'rm', '-rf', fixture.root]); } catch { /* ignore */ }
    }
    if (createdSlotUser) {
      try { run('sudo', ['-n', 'userdel', SLOT_USER]); } catch { /* ignore */ }
    }
    if (createdGroup) {
      try { run('sudo', ['-n', 'groupdel', SLOT_GROUP]); } catch { /* ignore */ }
    }
  }
});

test('client timeout maps to unknown outcome and refuses isolated fallback', { timeout: 50000 }, async () => {
  const { createServer } = await import('node:net');
  const { mkdtempSync } = await import('node:fs');
  const root = mkdtempSync(path.join(os.tmpdir(), 'tecp-s5-timeout-'));
  const socketPath = path.join(root, 'bridge.sock');
  const server = createServer((socket) => {
    socket.on('data', () => {
      // Hold the connection without a JSON line so the client times out.
    });
  });
  await new Promise((resolve) => server.listen(socketPath, resolve));
  const previous = {
    isolated: process.env.TECP_S5_ISOLATED_TEST,
    root: process.env.TECP_S5_TEST_ROOT,
    socket: process.env.TECP_S5_BRIDGE_SOCKET,
  };
  process.env.TECP_S5_ISOLATED_TEST = '1';
  process.env.TECP_S5_TEST_ROOT = root;
  process.env.TECP_S5_BRIDGE_SOCKET = socketPath;
  try {
    const { bridgeRequest } = await import('../../tecp-task-manager/src/githubLiveTransport.js');
    const started = Date.now();
    const timedOut = await bridgeRequest({ op: 'VERIFY_AUTHORITY' }, { socketPath, timeoutMs: 15_000 });
    assert.equal(Date.now() - started >= 14_000, true);
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.code, 'BRIDGE_TIMEOUT_UNKNOWN');
    assert.equal(timedOut.note, 'bridge timeout');
    const orchestrator = createS5ProductOrchestrator({ dataDir: path.join(root, 'task-manager'), env: process.env });
    const authorized = await orchestrator.authorizeOwnerExecution({
      requestId: 'gh-11',
      taskId: 'timeout-task',
      ownerDecision: {
        ok: true,
        decisionId: 'd-timeout',
        action: 'AUTHORIZE',
        authorityClass: 'AUTHENTICATED_OWNER_DECISION',
        ownerUserId: 'owner-42',
      },
    });
    assert.equal(authorized.ok, false);
    assert.equal(authorized.code, 'BRIDGE_TIMEOUT_UNKNOWN');
  } finally {
    if (previous.isolated === undefined) delete process.env.TECP_S5_ISOLATED_TEST;
    else process.env.TECP_S5_ISOLATED_TEST = previous.isolated;
    if (previous.root === undefined) delete process.env.TECP_S5_TEST_ROOT;
    else process.env.TECP_S5_TEST_ROOT = previous.root;
    if (previous.socket === undefined) delete process.env.TECP_S5_BRIDGE_SOCKET;
    else process.env.TECP_S5_BRIDGE_SOCKET = previous.socket;
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('dispatch timeout reconciles the durable launch record and rejects a second launch', { timeout: 50000 }, async () => {
  const { createServer } = await import('node:net');
  const { mkdtempSync, mkdirSync: mkdir } = await import('node:fs');
  const root = mkdtempSync(path.join(os.tmpdir(), 'tecp-s5-timeout-recon-'));
  const socketPath = path.join(root, 'bridge.sock');
  const launchDir = path.join(root, 'control', 'slot-launches');
  mkdir(path.join(root, 'task-manager'), { recursive: true });
  mkdir(launchDir, { recursive: true });
  const launchFile = path.join(launchDir, 'timeout-task.json');
  let launches = 0;
  const server = createServer((socket) => {
    let buf = '';
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (!buf.includes('\n')) return;
      const request = JSON.parse(buf.split('\n')[0] || '{}');
      if (request.op === 'VERIFY_AUTHORITY') {
        socket.end(`${JSON.stringify({
          ok: true,
          grantId: 'g-timeout',
          taskIds: ['timeout-task'],
          maxConcurrentSessions: 5,
        })}\n`);
        return;
      }
      if (request.op === 'OBSERVE') {
        const record = existsSync(launchFile) ? JSON.parse(readFileSync(launchFile, 'utf8')) : null;
        socket.end(`${JSON.stringify({
          ok: true,
          projection: { tasks: record ? [{ taskId: 'timeout-task', status: 'RUNNING' }] : [] },
          launchRecords: record ? [record] : [],
        })}\n`);
        return;
      }
      if (request.op === 'DISPATCH_LAUNCH') {
        if (existsSync(launchFile)) {
          socket.end(`${JSON.stringify({ ok: false, code: 'DUPLICATE_DISPATCH_REJECTED' })}\n`);
          return;
        }
        launches += 1;
        writeFileSync(launchFile, `${JSON.stringify({
          taskId: 'timeout-task',
          slot: 1,
          state: 'PROCESS_STARTED',
          requestId: request.requestId || 'timeout-req',
          grantJti: 'g-timeout',
          fencingToken: 'fence-1',
          pid: 4242,
        })}\n`);
        setTimeout(() => {
          try {
            socket.end(`${JSON.stringify({
              ok: true,
              code: 'SLOT_PROCESS_STARTED',
              taskId: 'timeout-task',
              sessionEstablished: false,
            })}\n`);
          } catch { /* client already timed out */ }
        }, 16000);
        return;
      }
      socket.end(`${JSON.stringify({ ok: false, code: 'BRIDGE_OPERATION_UNKNOWN' })}\n`);
    });
  });
  await new Promise((resolve) => server.listen(socketPath, resolve));
  const previous = {
    isolated: process.env.TECP_S5_ISOLATED_TEST,
    root: process.env.TECP_S5_TEST_ROOT,
    socket: process.env.TECP_S5_BRIDGE_SOCKET,
  };
  process.env.TECP_S5_ISOLATED_TEST = '1';
  process.env.TECP_S5_TEST_ROOT = root;
  process.env.TECP_S5_BRIDGE_SOCKET = socketPath;
  try {
    const orchestrator = createS5ProductOrchestrator({ dataDir: path.join(root, 'task-manager'), env: process.env });
    const started = Date.now();
    const timedOut = await orchestrator.dispatchRuntime({
      taskId: 'timeout-task',
      ownerDecision: { ok: true, decisionId: 'd-timeout-dispatch', action: 'DISPATCH' },
    });
    assert.equal(Date.now() - started >= 14_000, true);
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.code, 'BRIDGE_TIMEOUT_UNKNOWN');
    assert.equal(timedOut.note, 'bridge timeout');
    assert.equal(timedOut.reconciled, true);
    assert.equal(timedOut.durableLaunchRecord && timedOut.durableLaunchRecord.state, 'PROCESS_STARTED');
    assert.equal(timedOut.inFlight, true);
    assert.equal(launches, 1);
    const second = await orchestrator.dispatchRuntime({
      taskId: 'timeout-task',
      ownerDecision: { ok: true, decisionId: 'd-timeout-dispatch-2', action: 'DISPATCH' },
    });
    assert.equal(second.ok, false);
    assert.equal(launches, 1);
    const record = JSON.parse(readFileSync(launchFile, 'utf8'));
    assert.equal(record.state, 'PROCESS_STARTED');
  } finally {
    if (previous.isolated === undefined) delete process.env.TECP_S5_ISOLATED_TEST;
    else process.env.TECP_S5_ISOLATED_TEST = previous.isolated;
    if (previous.root === undefined) delete process.env.TECP_S5_TEST_ROOT;
    else process.env.TECP_S5_TEST_ROOT = previous.root;
    if (previous.socket === undefined) delete process.env.TECP_S5_BRIDGE_SOCKET;
    else process.env.TECP_S5_BRIDGE_SOCKET = previous.socket;
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('five isolated slot dispatch acknowledgements complete without waiting for session exit', { timeout: 180000 }, async (t) => {
  if (!sudoAvailable()) {
    t.skip('sudo -n is required for distinct OS principals');
    return;
  }
  if (process.getuid() !== 1000) {
    t.skip('Control Center principal UID 1000 is required');
    return;
  }
  let fixture = null;
  let broker = null;
  let bridge = null;
  let mock = null;
  let sessionVerifier = null;
  try {
    fixture = makeIsolatedRoot();
    const tasks = [1, 2, 3, 4, 5].map((slot) => ({
      taskId: `tecp-s5-slot-${slot}`,
      goal: `slot ${slot}`,
      fileAllowlist: [logical(`s5-ops/slot-${slot}.txt`)],
    }));
    writeFileSync(path.join(fixture.root, 'wrapper', 'tecp-s5-exec'), `#!/bin/bash
set -euo pipefail
if [[ "$(id -u)" -ne 0 ]]; then
  echo "TECP_S5_EXEC_REQUIRES_ROOT_WRAPPER" >&2
  exit 2
fi
SLOT="\${1:-}"
ROOT="${fixture.root}"
PRINCIPAL="tecp-s5-\${SLOT}"
TASK_ID=""
shift || true
while [[ $# -gt 0 ]]; do
  if [[ "$1" == "--task-id" ]]; then TASK_ID="$2"; shift 2; continue; fi
  shift
done
if [[ -z "$TASK_ID" ]]; then
  echo "TECP_S5_TASK_REQUIRED" >&2
  exit 2
fi
exec 3<"$ROOT/control/cursor-api.key"
exec 4<"$ROOT/authority/mission-grant.json"
exec 5<"$ROOT/control/test-owner.pub.pem"
exec 6<"$ROOT/control/test-kid.txt"
exec 7<"$ROOT/control/principals.json"
exec 8<"$ROOT/control/revoked.jti.log"
exec 9<"$ROOT/control/consumed.jti.log"
exec 10<"$ROOT/control/frozen-prestart-manifest.json"
exec 11<"$ROOT/control/session-instructions/\${TASK_ID}.json"
exec /usr/sbin/runuser -u "$PRINCIPAL" -- /usr/bin/env -i \\
  PATH="/usr/bin:/bin" HOME="/tmp" USER="$PRINCIPAL" LOGNAME="$PRINCIPAL" \\
  TECP_S5_ISOLATED_TEST=1 TECP_S5_TEST_ROOT="$ROOT" TECP_S5_TEST_BASELINE_SHA="${fixture.baseline}" \\
  TECP_S5_SOCKET="$ROOT/broker.sock" \\
  TECP_S5_CREDENTIAL_FD=3 TECP_S5_GRANT_FD=4 TECP_S5_TRUST_PUB_FD=5 TECP_S5_TRUST_KID_FD=6 \\
  TECP_S5_PRINCIPALS_FD=7 TECP_S5_REVOKED_FD=8 TECP_S5_CONSUMED_FD=9 TECP_S5_FREEZE_FD=10 TECP_S5_INSTRUCTION_FD=11 \\
  TECP_S5_PROVIDER_SUBSTITUTE=1 TECP_S5_CHECKSUM_ROUNDS=800000 TECP_S5_TASK_OUTPUT="s5-ops/slot-\${SLOT}.txt" \\
  TECP_S5_NODE="${process.execPath}" \\
  "${process.execPath}" "${path.join(repoRoot, 'tecp-s5-runtime', 'src', 'cli.js')}" \\
  run-session --slot "$SLOT" --task-id "$TASK_ID" --operational true
`);
    run('chmod', ['0755', path.join(fixture.root, 'wrapper', 'tecp-s5-exec')]);
    writeInstallationBaseline({
      filePath: installationBaselinePath(s5RuntimePaths()),
      sourceCommitSha: fixture.baseline,
      sourceTreeDigest: 'c'.repeat(64),
    });
    freezeAndSign(fixture, tasks);
    writeFileSync(path.join(fixture.root, 'control', 'consumed.jti.log'), '');
    writeFileSync(path.join(fixture.root, 'control', 'revoked.jti.log'), '');
    writeFileSync(path.join(fixture.root, 'control', 'github-issues.token'), 'isolated-github-token\n', { mode: 0o600 });
    writeFileSync(path.join(fixture.root, 'control', 'linear-api.key'), 'isolated-linear-key\n', { mode: 0o600 });
    writeFileSync(path.join(fixture.root, 'control', 'owner-user-id'), 'owner-42\n');
    sessionVerifier = await startOwnerSessionVerifier();
    writeFileSync(path.join(fixture.root, 'control', 'control-center-endpoint'), `${sessionVerifier.url}\n`);
    const specs = tasks.map((task, index) => ({
      taskId: task.taskId,
      goal: task.goal,
      baseSha: fixture.baseline,
      fileAllowlist: [`s5-ops/slot-${index + 1}.txt`],
      expectedResult: { kind: 'NON_EMPTY_FILE_MUTATION', path: `s5-ops/slot-${index + 1}.txt` },
      repository: 'sepehrraeisi/TitanGold',
      ownerActorId: 'owner-s5',
    }));
    mock = await startMockApis(specs);
    run('sudo', ['-n', 'chown', '-R', 'root:root', fixture.root]);
    run('sudo', ['-n', 'chmod', '0711', fixture.root]);
    run('sudo', ['-n', 'chmod', '0700', path.join(fixture.root, 'authority'), path.join(fixture.root, 'task-manager')]);
    run('sudo', ['-n', 'chmod', '0711', path.join(fixture.root, 'control')]);
    run('sudo', ['-n', 'chmod', '0600',
      path.join(fixture.root, 'authority', 'mission-grant.json'),
      path.join(fixture.root, 'control', 'consumed.jti.log'),
      path.join(fixture.root, 'control', 'revoked.jti.log'),
      path.join(fixture.root, 'control', 'github-issues.token'),
      path.join(fixture.root, 'control', 'linear-api.key'),
      path.join(fixture.root, 'control', 'cursor-api.key'),
      path.join(fixture.root, 'control', 'frozen-prestart-manifest.json'),
    ]);
    run('sudo', ['-n', 'chmod', '0644',
      path.join(fixture.root, 'control', 'test-owner.pub.pem'),
      path.join(fixture.root, 'control', 'test-kid.txt'),
      path.join(fixture.root, 'control', 'principals.json'),
    ]);
    run('sudo', ['-n', 'chmod', '0755', path.join(fixture.root, 'wrapper', 'tecp-s5-exec')]);
    for (let slot = 1; slot <= 5; slot += 1) {
      run('sudo', ['-n', 'chown', '-R', `tecp-s5-${slot}:tecp-s5`, path.join(fixture.root, `w${slot}`)]);
      run('sudo', ['-n', 'chmod', '0700', path.join(fixture.root, `w${slot}`)]);
    }
    const socketPath = path.join(fixture.root, 'bridge.sock');
    const bridgeEnv = {
      PATH: process.env.PATH,
      TECP_S5_ISOLATED_TEST: '1',
      TECP_S5_TEST_ROOT: fixture.root,
      TECP_S5_TEST_BASELINE_SHA: fixture.baseline,
      TECP_S5_BRIDGE_SOCKET: socketPath,
      TECP_S5_BRIDGE_HANDLER: path.join(here, '..', 'src', 'externalBridgeBroker.js'),
      TECP_S5_TASK_MANAGER_DATA_DIR: path.join(fixture.root, 'task-manager'),
      TECP_S5_NODE: process.execPath,
      TECP_S5_GITHUB_API_BASE: mock.githubBase,
      TECP_S5_LINEAR_API_BASE: mock.linearBase,
      TECP_S5_OWNER_SESSION_VERIFY_URL: sessionVerifier.url,
      TECP_S5_OWNER_SESSION_TOKEN: SESSION_TOKEN,
      TECP_MAILBOX_ALLOWLISTED_AUTHORS: 'sepehrraeisi',
      TECP_OWNER_USER_ID: 'owner-42',
      TECP_LINEAR_TEAM_ID: 'team-1',
      TECP_LINEAR_PROJECT_ID: 'project-1',
      TECP_S5_PROVIDER_SUBSTITUTE: '1',
      TECP_S5_CHECKSUM_ROUNDS: '800000',
      TECP_S5_SOCKET: path.join(fixture.root, 'broker.sock'),
      TECP_S5_COORDINATOR: path.join(repoRoot, 'tecp-s5-runtime', 'src', 'coordinatorCli.js'),
    };
    broker = spawn('sudo', [...sudoEnv(bridgeEnv), 'python3', path.join(repoRoot, 'tecp-s5-runtime', 'src', 'brokerServer.py')], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    drainChild(broker);
    for (let i = 0; i < 80; i += 1) {
      if (spawnSync('sudo', ['-n', 'test', '-S', path.join(fixture.root, 'broker.sock')]).status === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    bridge = spawn('sudo', [...sudoEnv(bridgeEnv), 'python3', path.join(repoRoot, 'tecp-s5-runtime', 'bin', 'tecp-s5-bridge')], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    drainChild(bridge);
    for (let i = 0; i < 80; i += 1) {
      if (spawnSync('sudo', ['-n', 'test', '-S', socketPath]).status === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const env = { ...process.env, ...bridgeEnv };
    delete env.TECP_S5_OFFLINE_FIXTURE;
    const previous = { ...process.env };
    Object.assign(process.env, env);
    try {
      const orchestrator = createS5ProductOrchestrator({ dataDir: path.join(fixture.root, 'task-manager'), env });
      const polled = await orchestrator.pollMailbox();
      assert.equal(polled.ok, true, JSON.stringify(polled));
      assert.equal((polled.ingested || []).length, 5, JSON.stringify(polled));
      for (const task of tasks) {
        const authorized = await orchestrator.authorizeOwnerExecution({
          requestId: `gh-${10 + Number(task.taskId.slice(-1))}`,
          taskId: task.taskId,
          ownerDecision: {
            ok: true,
            decisionId: `d-five-${task.taskId}`,
            action: 'AUTHORIZE',
            authorityClass: 'AUTHENTICATED_OWNER_DECISION',
            ownerUserId: 'owner-42',
          },
        });
        assert.equal(authorized.ok, true, JSON.stringify(authorized));
      }
      const started = Date.now();
      const dispatched = await Promise.all(tasks.map((task) => orchestrator.dispatchRuntime({
        taskId: task.taskId,
        ownerDecision: { ok: true, decisionId: `d-five-${task.taskId}`, action: 'DISPATCH' },
      })));
      for (const row of dispatched) {
        assert.equal(row.launch && row.launch.code, 'SLOT_PROCESS_STARTED', JSON.stringify(row));
        assert.equal(row.launch.sessionEstablished, false);
      }
      assert.equal(Date.now() - started < 30000, true, JSON.stringify(dispatched));
    } finally {
      for (const key of Object.keys(env)) {
        if (!(key in previous)) delete process.env[key];
      }
      Object.assign(process.env, previous);
    }
  } finally {
    releaseChild(broker);
    releaseChild(bridge);
    if (fixture) {
      killIsolatedFixtureProcesses(fixture.root);
      await new Promise((resolve) => setTimeout(resolve, 200));
      killIsolatedFixtureProcesses(fixture.root);
      try { run('sudo', ['-n', 'rm', '-rf', fixture.root]); } catch { /* ignore */ }
      if (existsSync(fixture.root)) {
        try { run('sudo', ['-n', 'rm', '-rf', fixture.root]); } catch { /* ignore */ }
      }
    }
    if (mock) await closeServer(mock.server);
    if (sessionVerifier) await closeServer(sessionVerifier.server);
  }
});
