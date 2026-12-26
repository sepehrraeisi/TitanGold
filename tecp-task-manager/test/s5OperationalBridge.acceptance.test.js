import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeIsolatedRoot, freezeAndSign, logical } from '../../tecp-s5-runtime/test/fixture.mjs';
import { writeInstallationBaseline, installationBaselinePath } from '../../tecp-s5-runtime/src/installationBaseline.js';
import { s5RuntimePaths } from '../../tecp-s5-runtime/src/osPrincipal.js';
import { createS5ProductOrchestrator } from '../src/taskManager.js';
import { verifyOperationalAuthority } from '../src/operationalAuthority.js';
import { createGithubLiveTransport } from '../src/githubLiveTransport.js';
import { createLinearLiveTransport } from '../src/linearLiveTransport.js';
import { handleBridgeRequest } from '../../tecp-s5-runtime/src/externalBridgeBroker.js';
import { buildLaunchArgv, launchAuthorizedSlotSession } from '../../tecp-s5-runtime/src/slotSessionLauncher.js';
import { archiveEvidenceCustody, acceptedEvidenceStores } from '../../tecp-s5-runtime/src/evidenceCustody.js';

const here = path.dirname(fileURLToPath(import.meta.url));

function startMockApis() {
  const issues = [];
  const comments = [];
  const linear = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    if (req.url.startsWith('/repos/sepehrraeisi/TitanGold/issues') && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(issues));
      return;
    }
    if (req.url.includes('/comments') && req.method === 'POST') {
      const parsed = JSON.parse(body || '{}');
      comments.push(parsed);
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: comments.length }));
      return;
    }
    if (req.url === '/graphql' && req.method === 'POST') {
      const parsed = JSON.parse(body || '{}');
      if (String(parsed.query || '').includes('searchIssues')) {
        const term = parsed.variables && parsed.variables.term;
        const found = linear.filter((row) => row.marker === term);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: { searchIssues: { nodes: found } } }));
        return;
      }
      const issue = { id: `lin-${linear.length + 1}`, url: `https://linear.example/${linear.length + 1}`, marker: 'TECP-TASK:tecp-s5-e2e-001' };
      linear.push(issue);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: { issueCreate: { success: true, issue } } }));
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        server,
        issues,
        comments,
        linear,
        githubBase: `http://127.0.0.1:${port}`,
        linearBase: `http://127.0.0.1:${port}`,
      });
    });
  });
}

async function startBridge(env) {
  const child = spawn('python3', [path.join(here, '..', '..', 'tecp-s5-runtime', 'bin', 'tecp-s5-bridge')], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const socketPath = env.TECP_S5_BRIDGE_SOCKET;
  for (let i = 0; i < 50; i += 1) {
    try {
      await fsp.access(socketPath);
      return child;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  child.kill();
  throw new Error('bridge socket did not appear');
}

test('operational authority rejects boolean, fixture, peer-only, and missing bindings', () => {
  const deniedBoolean = verifyOperationalAuthority({ liveWriteEnabled: true });
  assert.equal(deniedBoolean.code, 'BOOLEAN_OR_ENV_LIVE_WRITE_AUTHORITY');
  const deniedPeer = verifyOperationalAuthority({ peerUid: 1000 });
  assert.equal(deniedPeer.code, 'PEERCRED_IS_NOT_OWNER_AUTHORITY');
  const deniedFixture = verifyOperationalAuthority({
    ownerDecision: { ok: true, decisionId: 'd1' },
    grant: { ok: true, valid: true, grantId: 'g1', offlineFixture: true, signed: false },
    task: { taskId: 'tecp-s5-e2e-001', ownerAuthorization: { decisionId: 'd1' } },
  });
  assert.equal(deniedFixture.code, 'FIXTURE_GRANT_IS_NOT_LIVE_AUTHORITY');
});

test('product defaults reach GitHub, Linear, mailbox, and launcher boundaries', async () => {
  const fixture = makeIsolatedRoot();
  const spec = {
    taskId: 'tecp-s5-e2e-001',
    goal: 'Write independent marker s5-ops/e2e-001.txt',
    baseSha: fixture.baseline,
    fileAllowlist: ['s5-ops/e2e-001.txt'],
    repository: 'sepehrraeisi/TitanGold',
    ownerActorId: 'owner-s5',
  };
  writeInstallationBaseline({
    filePath: installationBaselinePath(s5RuntimePaths()),
    sourceCommitSha: fixture.baseline,
    sourceTreeDigest: 'c'.repeat(64),
  });
  freezeAndSign(fixture, [{ taskId: spec.taskId, fileAllowlist: [logical('s5-ops/e2e-001.txt')] }]);
  await import('node:fs').then(({ chmodSync }) => chmodSync(path.join(fixture.root, 'wrapper', 'tecp-s5-exec'), 0o755));
  writeInstallationBaseline({
    filePath: installationBaselinePath(s5RuntimePaths()),
    sourceCommitSha: fixture.baseline,
    sourceTreeDigest: 'c'.repeat(64),
  });
  await fsp.writeFile(path.join(fixture.root, 'control', 'github-issues.token'), 'isolated-github-token\n');
  await fsp.writeFile(path.join(fixture.root, 'control', 'linear-api.key'), 'isolated-linear-key\n');
  const mock = await startMockApis();
  mock.issues.push({
    id: 9001,
    number: 11,
    body: JSON.stringify(spec),
    title: 'public task',
    user: { login: 'sepehrraeisi' },
    html_url: 'https://github.com/sepehrraeisi/TitanGold/issues/11',
  });
  const env = {
    ...process.env,
    TECP_S5_ISOLATED_TEST: '1',
    TECP_S5_TEST_ROOT: fixture.root,
    TECP_S5_TEST_BASELINE_SHA: fixture.baseline,
    TECP_S5_BRIDGE_SOCKET: path.join(fixture.root, 'bridge.sock'),
    TECP_S5_TASK_MANAGER_DATA_DIR: path.join(fixture.root, 'task-manager'),
    TECP_MAILBOX_ALLOWLISTED_AUTHORS: 'sepehrraeisi',
    TECP_LINEAR_TEAM_ID: 'team-1',
    TECP_LINEAR_PROJECT_ID: 'project-1',
    TECP_S5_GITHUB_API_BASE: mock.githubBase,
    TECP_S5_LINEAR_API_BASE: mock.linearBase,
    TECP_S5_BRIDGE_HANDLER: path.join(here, '..', '..', 'tecp-s5-runtime', 'src', 'externalBridgeBroker.js'),
  };
  delete env.TECP_S5_OFFLINE_FIXTURE;
  const previous = { ...process.env };
  Object.assign(process.env, env);
  const bridge = await startBridge(env);
  try {
    const orchestrator = createS5ProductOrchestrator({
      dataDir: path.join(fixture.root, 'task-manager'),
      env,
    });
    const polled = await orchestrator.pollMailbox();
    assert.equal(polled.ok, true, polled.code);
    assert.equal(polled.executionAuthorized, false);
    assert.equal(polled.ingested[0].task.taskId, 'tecp-s5-e2e-001');
    assert.equal(polled.ingested[0].task.pendingOwnerAuthorization, true);

    const premature = await orchestrator.correlateExternalIssues({
      taskId: 'tecp-s5-e2e-001',
      ownerDecision: { ok: true, decisionId: 'd-live' },
    });
    assert.equal(premature.ok, false);

    const authorized = await orchestrator.authorizeOwnerExecution({
      requestId: 'gh-11',
      taskId: 'tecp-s5-e2e-001',
      ownerDecision: { ok: true, decisionId: 'd-live', action: 'AUTHORIZE' },
    });
    assert.equal(authorized.ok, true, authorized.code);

    const correlated = await orchestrator.correlateExternalIssues({
      taskId: 'tecp-s5-e2e-001',
      ownerDecision: { ok: true, decisionId: 'd-live', action: 'CORRELATE' },
    });
    assert.equal(correlated.ok, true, `${correlated.code} ${JSON.stringify(correlated.github)} ${JSON.stringify(correlated.linear)}`);
    assert.equal(correlated.task.githubCorrelation.externalId, '9001');
    assert.equal(correlated.github.code, 'BOUND_ORIGINATING_ISSUE');

    const liveGh = createGithubLiveTransport({ env });
    const search = await liveGh.searchByMarker({ marker: 'TECP-TASK:tecp-s5-e2e-001', repository: 'sepehrraeisi/TitanGold' });
    assert.notEqual(search.code, 'BRIDGE_HELPER_ABSENT');
    const liveLn = createLinearLiveTransport({ env });
    const lnSearch = await liveLn.searchByMarker({ marker: 'TECP-TASK:tecp-s5-e2e-001' });
    assert.notEqual(lnSearch.code, 'BRIDGE_HELPER_ABSENT');

    const argv = buildLaunchArgv({ slot: 1, taskId: 'tecp-s5-e2e-001' });
    assert.equal(argv.ok, true);
    assert.equal(argv.argv.includes('run-session'), true);
    assert.equal(argv.argv.includes('--operational'), true);

    const dispatched = await orchestrator.dispatchRuntime({
      taskId: 'tecp-s5-e2e-001',
      ownerDecision: { ok: true, decisionId: 'd-live', action: 'DISPATCH' },
    });
    assert.notEqual(dispatched.code, 'DISPATCH_REQUIRES_SLOT_SESSION');
    assert.equal(dispatched.ok, true, dispatched.code);
    assert.equal(dispatched.launch.invocationBoundaryReached, true);

    const duplicate = await orchestrator.dispatchRuntime({
      taskId: 'tecp-s5-e2e-001',
      ownerDecision: { ok: true, decisionId: 'd-live', action: 'DISPATCH' },
    });
    assert.equal(duplicate.ok, false);

    const delivered = await handleBridgeRequest({
      peer: { uid: process.getuid() },
      request: {
        op: 'DELIVER_RESULT',
        taskId: 'tecp-s5-e2e-001',
        ownerDecisionId: 'd-live',
        mailboxRequestId: 'gh-11',
        githubIssueId: '9001',
        githubIssueNumber: 11,
        result: { summary: 'sanitized isolated result' },
        requestId: 'deliver-1',
      },
    });
    assert.equal(delivered.ok, true, delivered.code);
    assert.equal(delivered.code, 'RESULT_PUBLISHED');
    assert.equal(mock.comments.length > 0, true);

    const archived = archiveEvidenceCustody({ taskId: 'tecp-s5-e2e-001' });
    assert.equal(archived.ok, true);
    assert.equal(archived.manifest.deletedAcceptedStores, false);
    assert.equal(acceptedEvidenceStores().length > 0, true);
  } finally {
    bridge.kill();
    mock.server.close();
    for (const key of Object.keys(env)) {
      if (!(key in previous)) delete process.env[key];
    }
    Object.assign(process.env, previous);
  }
});

test('root bridge denies unauthorized peers, slot principals, and missing authority', async () => {
  const fixture = makeIsolatedRoot();
  freezeAndSign(fixture, [{ taskId: 'tecp-s5-e2e-001', fileAllowlist: [logical('s5-ops/e2e-001.txt')] }]);
  writeInstallationBaseline({
    filePath: installationBaselinePath(s5RuntimePaths()),
    sourceCommitSha: fixture.baseline,
    sourceTreeDigest: 'd'.repeat(64),
  });
  process.env.TECP_S5_ISOLATED_TEST = '1';
  process.env.TECP_S5_TEST_ROOT = fixture.root;
  process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS = 'sepehrraeisi';
  const unauthorized = await handleBridgeRequest({
    peer: { uid: 4242 },
    request: { op: 'POLL_MAILBOX' },
  });
  assert.equal(unauthorized.code, 'BRIDGE_CALLER_UNAUTHORIZED');
  const slot = await handleBridgeRequest({
    peer: { uid: 2001 },
    request: { op: 'DISPATCH_LAUNCH', taskId: 'tecp-s5-e2e-001', ownerDecisionId: 'd1' },
  });
  assert.equal(slot.code, 'BRIDGE_CALLER_UNAUTHORIZED');
  const noAuth = await handleBridgeRequest({
    peer: { uid: process.getuid() },
    request: { op: 'DISPATCH_LAUNCH', taskId: 'tecp-s5-e2e-001' },
  });
  assert.equal(noAuth.ok, false);
  delete process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS;
  const pollNoAllow = await handleBridgeRequest({
    peer: { uid: process.getuid() },
    request: { op: 'POLL_MAILBOX' },
  });
  assert.equal(pollNoAllow.code, 'MAILBOX_AUTHOR_ALLOWLIST_UNCONFIGURED');
  const correlateNoAuth = await handleBridgeRequest({
    peer: { uid: process.getuid() },
    request: { op: 'GITHUB_SEARCH', taskId: 'tecp-s5-e2e-001', repository: 'other/repo' },
  });
  assert.equal(correlateNoAuth.ok, false);
  const wrongRepo = await handleBridgeRequest({
    peer: { uid: process.getuid() },
    request: {
      op: 'GITHUB_SEARCH',
      taskId: 'tecp-s5-e2e-001',
      ownerDecisionId: 'd1',
      repository: 'other/repo',
    },
  });
  assert.equal(wrongRepo.ok, false);
  const archiveNoGrant = await handleBridgeRequest({
    peer: { uid: process.getuid() },
    request: { op: 'ARCHIVE_EVIDENCE', taskId: 'tecp-s5-e2e-001' },
  });
  assert.equal(archiveNoGrant.ok, false);
});

test('same-UID CLI correlate and deliver are not Owner identity', async () => {
  const cli = path.join(here, '..', 'src', 'cli.js');
  const dir = await fsp.mkdtemp(path.join('/tmp', 'tecp-cli-'));
  const correlate = await new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, 'correlate', '--data-dir', dir, '--json', '--task-id', 't1'], {
      env: { ...process.env, TECP_TASK_MANAGER_DATA_DIR: dir },
    });
    let stdout = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.on('close', (code) => resolve({ code, stdout }));
  });
  assert.equal(correlate.code, 1);
  assert.equal(JSON.parse(correlate.stdout).code, 'SAME_UID_CLI_IS_NOT_AUTHENTICATED_OWNER_IDENTITY');
  const deliver = await new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, 'deliver-result', '--data-dir', dir, '--json', '--task-id', 't1', '--request-id', 'r1'], {
      env: { ...process.env, TECP_TASK_MANAGER_DATA_DIR: dir },
    });
    let stdout = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.on('close', (code) => resolve({ code, stdout }));
  });
  assert.equal(JSON.parse(deliver.stdout).code, 'SAME_UID_CLI_IS_NOT_AUTHENTICATED_OWNER_IDENTITY');
  for (const args of [
    ['authorize-execution', '--request-id', 'r1', '--task-id', 't1'],
    ['dispatch', '--task-id', 't1'],
    ['publish-result', '--request-id', 'r1', '--task-id', 't1'],
  ]) {
    const denied = await new Promise((resolve) => {
      const child = spawn(process.execPath, [cli, ...args, '--data-dir', dir, '--json'], {
        env: { ...process.env, TECP_TASK_MANAGER_DATA_DIR: dir },
      });
      let stdout = '';
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.on('close', (code) => resolve({ code, stdout }));
    });
    assert.equal(JSON.parse(denied.stdout).code, 'SAME_UID_CLI_IS_NOT_AUTHENTICATED_OWNER_IDENTITY');
  }
});

test('root bridge fail-closes mismatched Owner decision, Linear target, stale baseline, grant, replay, and missing authority', async () => {
  const fixture = makeIsolatedRoot();
  const spec = {
    taskId: 'tecp-s5-e2e-001',
    goal: 'Write independent marker s5-ops/e2e-001.txt',
    baseSha: fixture.baseline,
    fileAllowlist: ['s5-ops/e2e-001.txt'],
    repository: 'sepehrraeisi/TitanGold',
    ownerActorId: 'owner-s5',
  };
  writeInstallationBaseline({
    filePath: installationBaselinePath(s5RuntimePaths()),
    sourceCommitSha: fixture.baseline,
    sourceTreeDigest: 'c'.repeat(64),
  });
  freezeAndSign(fixture, [{ taskId: spec.taskId, fileAllowlist: [logical('s5-ops/e2e-001.txt')] }]);
  await fsp.writeFile(path.join(fixture.root, 'control', 'github-issues.token'), 'isolated-github-token\n');
  await fsp.writeFile(path.join(fixture.root, 'control', 'linear-api.key'), 'isolated-linear-key\n');
  process.env.TECP_S5_ISOLATED_TEST = '1';
  process.env.TECP_S5_TEST_ROOT = fixture.root;
  process.env.TECP_S5_TEST_BASELINE_SHA = fixture.baseline;
  process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS = 'sepehrraeisi';
  process.env.TECP_LINEAR_TEAM_ID = 'team-1';
  process.env.TECP_LINEAR_PROJECT_ID = 'project-1';
  process.env.TECP_S5_TASK_MANAGER_DATA_DIR = path.join(fixture.root, 'task-manager');
  delete process.env.TECP_S5_OFFLINE_FIXTURE;
  const orch = createS5ProductOrchestrator({
    dataDir: path.join(fixture.root, 'task-manager'),
    env: process.env,
  });
  const ingested = await orch.ingestMailboxRequest({
    requestId: 'gh-11',
    author: 'sepehrraeisi',
    body: JSON.stringify(spec),
    githubIssueId: '9001',
    githubIssueNumber: 11,
    fromRootPoll: true,
  });
  assert.equal(ingested.ok, true, ingested.code);
  const authorized = await orch.authorizeOwnerExecution({
    requestId: 'gh-11',
    taskId: spec.taskId,
    ownerDecision: { ok: true, decisionId: 'd-live', action: 'AUTHORIZE' },
  });
  assert.equal(authorized.ok, true, authorized.code);
  const uid = process.getuid();
  const mismatch = await handleBridgeRequest({
    peer: { uid },
    request: { op: 'DISPATCH_LAUNCH', taskId: spec.taskId, ownerDecisionId: 'WRONG-DECISION', requestId: 'neg-mismatch' },
  });
  assert.equal(mismatch.code, 'OWNER_DECISION_MISMATCH');
  await fsp.writeFile(path.join(fixture.root, 'control', 'authorization-decisions.jsonl'), `${JSON.stringify({
    decisionId: 'd-live',
    ok: false,
    authorized: false,
    action: 'REJECT',
    taskId: spec.taskId,
  })}\n`);
  const rejectedLog = await handleBridgeRequest({
    peer: { uid },
    request: { op: 'CORRELATE', taskId: spec.taskId, ownerDecisionId: 'd-live', requestId: 'neg-reject-log' },
  });
  assert.equal(rejectedLog.code, 'OWNER_DECISION_REJECTED');
  await fsp.writeFile(path.join(fixture.root, 'control', 'authorization-decisions.jsonl'), `${JSON.stringify({
    decisionId: 'd-live',
    ok: true,
    authorized: true,
    action: 'AUTHORIZE',
    taskId: spec.taskId,
  })}\n`);
  const noDecision = await handleBridgeRequest({
    peer: { uid },
    request: { op: 'CORRELATE', taskId: spec.taskId, requestId: 'neg-nodecision' },
  });
  assert.equal(noDecision.ok, false);
  const deliverNoDecision = await handleBridgeRequest({
    peer: { uid },
    request: { op: 'DELIVER_RESULT', taskId: spec.taskId, mailboxRequestId: 'gh-11', requestId: 'neg-deliver' },
  });
  assert.equal(deliverNoDecision.ok, false);
  const wrongTeam = await handleBridgeRequest({
    peer: { uid },
    request: {
      op: 'LINEAR_CREATE',
      taskId: spec.taskId,
      ownerDecisionId: 'd-live',
      teamId: 'attacker-team',
      projectId: 'attacker-project',
      title: 't',
      body: 'b',
      marker: 'TECP-TASK:tecp-s5-e2e-001',
      requestId: 'neg-linear',
    },
  });
  assert.equal(wrongTeam.code, 'LINEAR_TEAM_PROJECT_BINDING_MISMATCH');
  const replayFirst = await handleBridgeRequest({
    peer: { uid },
    request: { op: 'CORRELATE', taskId: spec.taskId, ownerDecisionId: 'd-live', requestId: 'replay-1' },
  });
  assert.equal(replayFirst.ok, true, replayFirst.code);
  const replaySecond = await handleBridgeRequest({
    peer: { uid },
    request: { op: 'CORRELATE', taskId: spec.taskId, ownerDecisionId: 'd-live', requestId: 'replay-1' },
  });
  assert.equal(replaySecond.code, 'BRIDGE_REPLAY_REJECTED');
  writeInstallationBaseline({
    filePath: installationBaselinePath(s5RuntimePaths()),
    sourceCommitSha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    sourceTreeDigest: 'd'.repeat(64),
  });
  const stale = await handleBridgeRequest({
    peer: { uid },
    request: { op: 'ARCHIVE_EVIDENCE', taskId: spec.taskId, ownerDecisionId: 'd-live', requestId: 'neg-stale' },
  });
  assert.equal(stale.code, 'STALE_INSTALLATION_BASELINE');
  writeInstallationBaseline({
    filePath: installationBaselinePath(s5RuntimePaths()),
    sourceCommitSha: fixture.baseline,
    sourceTreeDigest: 'c'.repeat(64),
  });
  await fsp.writeFile(path.join(fixture.root, 'authority', 'mission-grant.json'), `${JSON.stringify({
    kind: 'TECP_S5_MISSION_GRANT_V1',
    claims: { jti: 'bad' },
    signature: '00',
  })}\n`);
  const badGrant = await handleBridgeRequest({
    peer: { uid },
    request: { op: 'DISPATCH_LAUNCH', taskId: spec.taskId, ownerDecisionId: 'd-live', requestId: 'neg-grant' },
  });
  assert.equal(badGrant.ok, false);
  const forgedIngest = await orch.ingestMailboxRequest({
    requestId: 'forged-1',
    author: 'sepehrraeisi',
    body: JSON.stringify(spec),
    githubIssueId: '1',
    githubIssueNumber: 1,
  });
  assert.equal(forgedIngest.code, 'MAILBOX_INGEST_REQUIRES_ROOT_POLL');
});

test('launcher rejects arbitrary slot and task schemas and duplicate launches', async () => {
  const fixture = makeIsolatedRoot();
  writeInstallationBaseline({
    filePath: installationBaselinePath(s5RuntimePaths()),
    sourceCommitSha: fixture.baseline,
    sourceTreeDigest: 'e'.repeat(64),
  });
  freezeAndSign(fixture, [{ taskId: 'tecp-s5-e2e-001', fileAllowlist: [logical('s5-ops/e2e-001.txt')] }]);
  const bad = buildLaunchArgv({ slot: 9, taskId: 'tecp-s5-e2e-001' });
  assert.equal(bad.code, 'SLOT_SCHEMA_INVALID');
  const launched = [];
  const first = await launchAuthorizedSlotSession({
    taskId: 'tecp-s5-e2e-001',
    spawnImpl: (exe, argv, opts) => {
      launched.push({ exe, argv, shell: opts.shell });
      return {
        stdout: { on() {} },
        stderr: { on() {} },
        on(event, cb) { if (event === 'close') cb(0); },
      };
    },
  });
  assert.equal(first.ok, true);
  assert.equal(launched[0].shell, false);
  const second = await launchAuthorizedSlotSession({ taskId: 'tecp-s5-e2e-001' });
  assert.equal(second.code, 'DUPLICATE_DISPATCH_REJECTED');
});
