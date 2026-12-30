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
import { readFileSync } from 'node:fs';
import { buildFrozenPrestartManifest, hashFrozenManifest, verifyFrozenPrestartManifest } from '../../tecp-s5-runtime/src/frozenManifest.js';

const here = path.dirname(fileURLToPath(import.meta.url));

function authenticatedOwnerDecision(decisionId, action = 'AUTHORIZE') {
  return {
    ok: true,
    decisionId,
    action,
    authorityClass: 'AUTHENTICATED_OWNER_DECISION',
    ownerUserId: 'owner-42',
  };
}

const ISOLATED_OWNER_SESSION_TOKEN = 'isolated-owner-session';

async function startOwnerSessionVerifier() {
  const server = createServer((req, res) => {
    const auth = String(req.headers.authorization || '');
    if (auth !== `Bearer ${ISOLATED_OWNER_SESSION_TOKEN}`) {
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
  const url = `http://127.0.0.1:${server.address().port}/session/owner`;
  process.env.TECP_S5_OWNER_SESSION_VERIFY_URL = url;
  process.env.TECP_S5_OWNER_SESSION_TOKEN = ISOLATED_OWNER_SESSION_TOKEN;
  return {
    url,
    close: () => server.close(),
  };
}

async function writeE2eInstruction(fixture, taskId = 'tecp-s5-e2e-001') {
  const { buildSessionInstruction, writeSessionInstruction, readSessionInstructionFile, verifySessionInstruction } = await import('../../tecp-s5-runtime/src/sessionInstruction.js');
  const existing = readSessionInstructionFile(taskId);
  if (existing.ok) {
    const verified = verifySessionInstruction(existing.instruction, { taskId });
    if (!verified.ok) throw new Error(verified.code);
    return;
  }
  const built = buildSessionInstruction({
    taskId,
    goal: 'Write independent marker s5-ops/e2e-001.txt',
    repository: 'sepehrraeisi/TitanGold',
    baseSha: fixture.baseline,
    fileAllowlist: ['s5-ops/e2e-001.txt'],
    expectedResult: { kind: 'NON_EMPTY_FILE_MUTATION', path: 's5-ops/e2e-001.txt' },
    mailboxBodySha256: 'a'.repeat(64),
    grantJti: 's5-jti-test-001',
  });
  if (!built.ok) throw new Error(built.code);
  const written = writeSessionInstruction(built.instruction);
  if (!written.ok) throw new Error(written.code);
}

async function writePendingTask(fixture, taskId) {
  const dir = path.join(fixture.root, 'task-manager', 'tasks');
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, `${taskId}.json`), `${JSON.stringify({
    taskId,
    status: 'PENDING',
    lease: null,
  }, null, 2)}\n`);
}

async function writeRootDispatchAuthorization(fixture, taskId, grantJti = 's5-jti-test-001') {
  const dir = path.join(fixture.root, 'control', 'dispatch-authorizations');
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${taskId}.json`);
  await fsp.writeFile(file, `${JSON.stringify({
    kind: 'S5_DISPATCH_AUTHORIZATION',
    taskId,
    grantJti,
    fencingToken: `${grantJti}:${taskId}`,
    recordedBy: 'ROOT_BRIDGE',
  }, null, 2)}\n`);
  await fsp.chmod(file, 0o600);
}

async function writeOwnerResultIntent(taskId, decisionId = 'd-accept', action = 'ACCEPT') {
  const { s5RuntimePaths } = await import('../../tecp-s5-runtime/src/osPrincipal.js');
  const paths = s5RuntimePaths();
  const dir = path.join(paths.dataDir, 'owner-result-intents');
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, `${taskId}.json`), `${JSON.stringify({
    kind: 'S5_OWNER_RESULT_INTENT',
    taskId,
    decisionId,
    ownerUserId: 'owner-42',
    authorityClass: 'AUTHENTICATED_OWNER_DECISION',
    action,
  }, null, 2)}\n`);
}

async function recordOwnerAccept(taskId, authorizeDecisionId, requestId) {
  await writeOwnerResultIntent(taskId, 'd-accept', 'ACCEPT');
  return handleBridgeRequest({
    peer: { uid: process.getuid() },
    request: {
      op: 'RECORD_OWNER_RESULT',
      taskId,
      ownerDecisionId: 'd-accept',
      authorizeDecisionId,
      ownerDecision: authenticatedOwnerDecision('d-accept', 'ACCEPT'),
      sessionToken: ISOLATED_OWNER_SESSION_TOKEN,
      requestId,
    },
  });
}

function startMockApis() {
  const issues = [];
  const comments = [];
  const linear = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    if (req.url.startsWith('/repos/sepehrraeisi/TitanGold/issues') && req.method === 'GET') {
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
        const found = linear.filter((row) => row.marker === term).map((row) => ({
          id: row.id,
          identifier: row.id,
          url: row.url,
          title: row.marker,
          description: row.marker,
          marker: row.marker,
          team: { id: row.teamId || 'team-1' },
          project: { id: row.projectId || 'project-1' },
        }));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: { searchIssues: { nodes: found } } }));
        return;
      }
      const issue = {
        id: `lin-${linear.length + 1}`,
        url: `https://linear.example/${linear.length + 1}`,
        marker: 'TECP-TASK:tecp-s5-e2e-001',
        teamId: 'team-1',
        projectId: 'project-1',
      };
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
      expectedResult: { kind: 'NON_EMPTY_FILE_MUTATION', path: 's5-ops/e2e-001.txt' },
    repository: 'sepehrraeisi/TitanGold',
    ownerActorId: 'owner-s5',
  };
  writeInstallationBaseline({
    filePath: installationBaselinePath(s5RuntimePaths()),
    sourceCommitSha: fixture.baseline,
    sourceTreeDigest: 'c'.repeat(64),
  });
  freezeAndSign(fixture, [{ taskId: spec.taskId, fileAllowlist: [logical('s5-ops/e2e-001.txt')] }]);
  const frozen = JSON.parse(readFileSync(path.join(fixture.root, 'control', 'frozen-prestart-manifest.json'), 'utf8'));
  assert.equal(frozen.nodeBinPath, process.execPath);
  assert.equal(typeof frozen.nodeBinBytes, 'number');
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
    created_at: '2026-12-26T00:00:00Z',
    updated_at: '2026-12-26T00:00:00Z',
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
    TECP_OWNER_USER_ID: 'owner-42',
  };
  delete env.TECP_S5_OFFLINE_FIXTURE;
  assert.equal(env.TECP_S5_NODE, undefined);
  const previous = { ...process.env };
  Object.assign(process.env, env);
  const sessionVerifier = await startOwnerSessionVerifier();
  env.TECP_S5_OWNER_SESSION_VERIFY_URL = process.env.TECP_S5_OWNER_SESSION_VERIFY_URL;
  env.TECP_S5_OWNER_SESSION_TOKEN = process.env.TECP_S5_OWNER_SESSION_TOKEN;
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
      ownerDecision: authenticatedOwnerDecision('d-live'),
    });
    assert.equal(authorized.ok, true, authorized.code);

    const correlated = await orchestrator.correlateExternalIssues({
      taskId: 'tecp-s5-e2e-001',
      ownerDecision: { ok: true, decisionId: 'd-live', action: 'CORRELATE' },
    });
    assert.equal(correlated.ok, true, correlated.code);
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
    assert.equal(dispatched.launch.invocationBoundaryReached, true);
    assert.equal(dispatched.launch.sessionEstablished, false);
    assert.equal(dispatched.launch.providerSessionSuccessful, false);
    assert.equal(dispatched.taskMarkedSuccessful === true, false);

    const duplicate = await orchestrator.dispatchRuntime({
      taskId: 'tecp-s5-e2e-001',
      ownerDecision: { ok: true, decisionId: 'd-live', action: 'DISPATCH' },
    });
    assert.equal(duplicate.ok, false);

    const pendingDeliver = await handleBridgeRequest({
      peer: { uid: process.getuid() },
      request: {
        op: 'DELIVER_RESULT',
        taskId: 'tecp-s5-e2e-001',
        ownerDecisionId: 'd-live',
        mailboxRequestId: 'gh-11',
        githubIssueId: '9001',
        githubIssueNumber: 11,
        sessionToken: ISOLATED_OWNER_SESSION_TOKEN,
        result: { summary: 'sanitized isolated result' },
        requestId: 'deliver-pending',
      },
    });
    assert.equal(pendingDeliver.ok, false);
    assert.equal(pendingDeliver.code, 'DELIVER_REQUIRES_TERMINAL_OWNER_RESULT');
    const taskFile = path.join(fixture.root, 'task-manager', 'tasks', 'tecp-s5-e2e-001.json');
    const task = JSON.parse(await fsp.readFile(taskFile, 'utf8'));
    task.status = 'OWNER_ACCEPTED';
    await fsp.writeFile(taskFile, `${JSON.stringify(task, null, 2)}\n`);
    const forgedStatusDeliver = await handleBridgeRequest({
      peer: { uid: process.getuid() },
      request: {
        op: 'DELIVER_RESULT',
        taskId: 'tecp-s5-e2e-001',
        ownerDecisionId: 'd-live',
        mailboxRequestId: 'gh-11',
        githubIssueId: '9001',
        githubIssueNumber: 11,
        sessionToken: ISOLATED_OWNER_SESSION_TOKEN,
        result: { summary: 'sanitized isolated result' },
        requestId: 'deliver-forged-status',
      },
    });
    assert.equal(forgedStatusDeliver.code, 'DELIVER_REQUIRES_INDEPENDENT_OWNER_RESULT');
    const acceptedLog = await recordOwnerAccept('tecp-s5-e2e-001', 'd-live', 'accept-1');
    assert.equal(acceptedLog.ok, true, acceptedLog.code);
    const delivered = await handleBridgeRequest({
      peer: { uid: process.getuid() },
      request: {
        op: 'DELIVER_RESULT',
        taskId: 'tecp-s5-e2e-001',
        ownerDecisionId: 'd-live',
        mailboxRequestId: 'gh-11',
        githubIssueId: '9001',
        githubIssueNumber: 11,
        sessionToken: ISOLATED_OWNER_SESSION_TOKEN,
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
    sessionVerifier.close();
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
    request: { op: 'POLL_MAILBOX', requestId: 'unauth-poll' },
  });
  assert.equal(unauthorized.code, 'BRIDGE_CALLER_UNAUTHORIZED');
  const slot = await handleBridgeRequest({
    peer: { uid: 2001 },
    request: { op: 'DISPATCH_LAUNCH', taskId: 'tecp-s5-e2e-001', ownerDecisionId: 'd1', requestId: 'slot-dispatch' },
  });
  assert.equal(slot.code, 'BRIDGE_CALLER_UNAUTHORIZED');
  const noAuth = await handleBridgeRequest({
    peer: { uid: process.getuid() },
    request: { op: 'DISPATCH_LAUNCH', taskId: 'tecp-s5-e2e-001', requestId: 'noauth-dispatch' },
  });
  assert.equal(noAuth.ok, false);
  delete process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS;
  const pollNoAllow = await handleBridgeRequest({
    peer: { uid: process.getuid() },
    request: { op: 'POLL_MAILBOX', requestId: 'poll-no-allow' },
  });
  assert.equal(pollNoAllow.code, 'MAILBOX_AUTHOR_ALLOWLIST_UNCONFIGURED');
  const correlateNoAuth = await handleBridgeRequest({
    peer: { uid: process.getuid() },
    request: { op: 'GITHUB_SEARCH', taskId: 'tecp-s5-e2e-001', repository: 'other/repo', requestId: 'search-noauth' },
  });
  assert.equal(correlateNoAuth.ok, false);
  const wrongRepo = await handleBridgeRequest({
    peer: { uid: process.getuid() },
    request: {
      op: 'GITHUB_SEARCH',
      taskId: 'tecp-s5-e2e-001',
      ownerDecisionId: 'd1',
      repository: 'other/repo',
      requestId: 'search-wrong-repo',
    },
  });
  assert.equal(wrongRepo.ok, false);
  const archiveNoGrant = await handleBridgeRequest({
    peer: { uid: process.getuid() },
    request: { op: 'ARCHIVE_EVIDENCE', taskId: 'tecp-s5-e2e-001', requestId: 'archive-nogrant' },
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
      expectedResult: { kind: 'NON_EMPTY_FILE_MUTATION', path: 's5-ops/e2e-001.txt' },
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
  const failCloseIssue = {
    id: 9001,
    number: 11,
    body: JSON.stringify(spec),
    title: 'public task',
    user: { login: 'sepehrraeisi' },
    created_at: '2026-12-26T00:00:00Z',
    updated_at: '2026-12-26T00:00:00Z',
  };
  const failCloseMockState = await startMockApis();
  failCloseMockState.issues.push(failCloseIssue);
  const failCloseMock = failCloseMockState.server;
  process.env.TECP_S5_ISOLATED_TEST = '1';
  process.env.TECP_S5_TEST_ROOT = fixture.root;
  process.env.TECP_S5_TEST_BASELINE_SHA = fixture.baseline;
  process.env.TECP_MAILBOX_ALLOWLISTED_AUTHORS = 'sepehrraeisi';
  process.env.TECP_LINEAR_TEAM_ID = 'team-1';
  process.env.TECP_LINEAR_PROJECT_ID = 'project-1';
  process.env.TECP_S5_TASK_MANAGER_DATA_DIR = path.join(fixture.root, 'task-manager');
  process.env.TECP_S5_GITHUB_API_BASE = `http://127.0.0.1:${failCloseMock.address().port}`;
  process.env.TECP_S5_LINEAR_API_BASE = `http://127.0.0.1:${failCloseMock.address().port}`;
  process.env.TECP_OWNER_USER_ID = 'owner-42';
  delete process.env.TECP_S5_OFFLINE_FIXTURE;
  const sessionVerifier = await startOwnerSessionVerifier();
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
    ownerDecision: authenticatedOwnerDecision('d-live'),
  });
  assert.equal(authorized.ok, true, authorized.code);
  const uid = process.getuid();
  const mismatch = await handleBridgeRequest({
    peer: { uid },
    request: { op: 'DISPATCH_LAUNCH', taskId: spec.taskId, ownerDecisionId: 'WRONG-DECISION', sessionToken: ISOLATED_OWNER_SESSION_TOKEN, requestId: 'neg-mismatch' },
  });
  assert.equal(mismatch.code, 'OWNER_DECISION_MISMATCH');
  await fsp.writeFile(path.join(fixture.root, 'control', 'authorization-decisions.jsonl'), `${JSON.stringify({
    decisionId: 'd-live',
    ok: false,
    authorized: false,
    action: 'REJECT',
    taskId: spec.taskId,
    recordedBy: 'ROOT_BRIDGE',
  })}\n`);
  await fsp.chmod(path.join(fixture.root, 'control', 'authorization-decisions.jsonl'), 0o600);
  const rejectedLog = await handleBridgeRequest({
    peer: { uid },
    request: { op: 'CORRELATE', taskId: spec.taskId, ownerDecisionId: 'd-live', sessionToken: ISOLATED_OWNER_SESSION_TOKEN, requestId: 'neg-reject-log' },
  });
  assert.equal(rejectedLog.code, 'OWNER_DECISION_REJECTED');
  await fsp.writeFile(path.join(fixture.root, 'control', 'authorization-decisions.jsonl'), `${JSON.stringify({
    decisionId: 'd-live',
    ok: true,
    authorized: true,
    action: 'AUTHORIZE',
    taskId: spec.taskId,
    recordedBy: 'ROOT_BRIDGE',
  })}\n`);
  await fsp.chmod(path.join(fixture.root, 'control', 'authorization-decisions.jsonl'), 0o600);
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
    request: { op: 'CORRELATE', taskId: spec.taskId, ownerDecisionId: 'd-live', sessionToken: ISOLATED_OWNER_SESSION_TOKEN, requestId: 'replay-1' },
  });
  assert.equal(replayFirst.ok, true, replayFirst.code);
  const replaySecond = await handleBridgeRequest({
    peer: { uid },
    request: { op: 'CORRELATE', taskId: spec.taskId, ownerDecisionId: 'd-live', sessionToken: ISOLATED_OWNER_SESSION_TOKEN, requestId: 'replay-1' },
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
    request: { op: 'DISPATCH_LAUNCH', taskId: spec.taskId, ownerDecisionId: 'd-live', sessionToken: ISOLATED_OWNER_SESSION_TOKEN, requestId: 'neg-grant' },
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
  failCloseMock.close();
  sessionVerifier.close();
});

test('launcher rejects arbitrary slot and task schemas and duplicate launches', async () => {
  const fixture = makeIsolatedRoot();
  writeInstallationBaseline({
    filePath: installationBaselinePath(s5RuntimePaths()),
    sourceCommitSha: fixture.baseline,
    sourceTreeDigest: 'e'.repeat(64),
  });
  freezeAndSign(fixture, [{ taskId: 'tecp-s5-e2e-001', fileAllowlist: [logical('s5-ops/e2e-001.txt')] }]);
  await writePendingTask(fixture, 'tecp-s5-e2e-001');
  await writeE2eInstruction(fixture);
  const bad = buildLaunchArgv({ slot: 9, taskId: 'tecp-s5-e2e-001' });
  assert.equal(bad.code, 'SLOT_SCHEMA_INVALID');
  const launched = [];
  const missingIntent = await launchAuthorizedSlotSession({ taskId: 'tecp-s5-e2e-001' });
  assert.equal(missingIntent.code, 'DISPATCH_INTENT_REQUIRED');
  await fsp.mkdir(path.join(fixture.root, 'task-manager', 'dispatch-intents'), { recursive: true });
  await fsp.writeFile(
    path.join(fixture.root, 'task-manager', 'dispatch-intents', 'tecp-s5-e2e-001.json'),
    `${JSON.stringify({ kind: 'S5_DISPATCH_INTENT', taskId: 'tecp-s5-e2e-001' })}\n`,
  );
  const missingRootAuth = await launchAuthorizedSlotSession({ taskId: 'tecp-s5-e2e-001' });
  assert.equal(missingRootAuth.code, 'DISPATCH_AUTHORIZATION_REQUIRED');
  await writeRootDispatchAuthorization(fixture, 'tecp-s5-e2e-001');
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
  assert.equal(first.ok, false);
  assert.equal(first.code, 'SLOT_PROCESS_EXITED');
  assert.notEqual(first.code, 'SLOT_SESSION_LAUNCHED');
  assert.equal(first.sessionEstablished, false);
  assert.equal(first.providerSessionSuccessful, false);
  assert.equal(first.invocationBoundaryReached, true);
  assert.equal(launched[0].shell, false);
  const second = await launchAuthorizedSlotSession({ taskId: 'tecp-s5-e2e-001' });
  assert.equal(second.code, 'DUPLICATE_DISPATCH_REJECTED');
});

test('acceptance findings R01-R06 fail closed under adversarial fixtures', async () => {
  const fixture = makeIsolatedRoot();
  const spec = {
    taskId: 'tecp-s5-e2e-001',
    goal: 'Write independent marker s5-ops/e2e-001.txt',
    baseSha: fixture.baseline,
    fileAllowlist: ['s5-ops/e2e-001.txt'],
      expectedResult: { kind: 'NON_EMPTY_FILE_MUTATION', path: 's5-ops/e2e-001.txt' },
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
  process.env.TECP_OWNER_USER_ID = 'owner-42';
  delete process.env.TECP_S5_OFFLINE_FIXTURE;

  const issues = [
    {
      id: 9001,
      number: 11,
      body: JSON.stringify(spec),
      title: 'public task',
      user: { login: 'sepehrraeisi' },
      created_at: '2026-12-26T00:00:00Z',
      updated_at: '2026-12-26T00:00:00Z',
    },
    {
      id: 9002,
      number: 12,
      body: JSON.stringify(spec),
      title: 'pull request',
      user: { login: 'sepehrraeisi' },
      pull_request: { url: 'https://example.invalid/pr/12' },
      created_at: '2026-12-26T00:00:00Z',
      updated_at: '2026-12-26T00:00:00Z',
    },
    {
      id: 9003,
      number: 13,
      body: 'unrelated commentary',
      title: 'unrelated',
      user: { login: 'sepehrraeisi' },
      created_at: '2026-12-26T00:00:00Z',
      updated_at: '2026-12-26T00:00:00Z',
    },
    {
      id: 9004,
      number: 14,
      body: JSON.stringify({ ...spec, taskId: 'tecp-s5-e2e-002' }),
      title: 'edited task',
      user: { login: 'sepehrraeisi' },
      created_at: '2026-12-26T00:00:00Z',
      updated_at: '2026-12-26T01:00:00Z',
    },
  ];
  const linearNodes = [{
    id: 'lin-attacker',
    url: 'https://linear.example/attacker',
    title: 'TECP-TASK:tecp-s5-e2e-001',
    description: 'TECP-TASK:tecp-s5-e2e-001',
    team: { id: 'attacker-team' },
    project: { id: 'attacker-project' },
  }];
  let linearCreates = 0;
  const mock = await new Promise((resolve) => {
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString('utf8');
      if (req.url.startsWith('/repos/sepehrraeisi/TitanGold/issues') && req.method === 'GET') {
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
      if (req.url === '/graphql' && req.method === 'POST') {
        const parsed = JSON.parse(body || '{}');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (String(parsed.query || '').includes('issueCreate')) {
          linearCreates += 1;
          res.end(JSON.stringify({
            data: { issueCreate: { success: true, issue: { id: `lin-created-${linearCreates}`, url: 'https://linear.example/created' } } },
          }));
          return;
        }
        res.end(JSON.stringify({ data: { searchIssues: { nodes: linearNodes } } }));
        return;
      }
      if (String(req.url || '').includes('/comments') && req.method === 'POST') {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 1 }));
        return;
      }
      res.writeHead(404);
      res.end('{}');
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
  const port = mock.address().port;
  process.env.TECP_S5_GITHUB_API_BASE = `http://127.0.0.1:${port}`;
  process.env.TECP_S5_LINEAR_API_BASE = `http://127.0.0.1:${port}`;
  const uid = process.getuid();
  const sessionVerifier = await startOwnerSessionVerifier();
  try {
    const polled = await handleBridgeRequest({
      peer: { uid },
      request: { op: 'POLL_MAILBOX', requestId: 'adv-poll' },
    });
    assert.equal(polled.ok, true, polled.code);
    assert.equal(polled.issues.some((row) => row.githubIssueNumber === 12), false);
    assert.equal(polled.issues.some((row) => row.githubIssueNumber === 13), false);
    const edited = polled.issues.find((row) => row.githubIssueNumber === 14);
    assert.equal(edited.edited, true);
    const approved = polled.issues.find((row) => row.githubIssueNumber === 11);
    assert.equal(approved.edited, false);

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
    const pendingRecord = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'RECORD_OWNER_DECISION',
        taskId: spec.taskId,
        ownerDecisionId: 'd-live',
        ownerDecision: authenticatedOwnerDecision('d-live'),
        requestId: 'adv-pending-record-no-intent',
      },
    });
    assert.equal(pendingRecord.code, 'OWNER_SESSION_PROOF_REQUIRED');
    const forgedIntentNoSession = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'RECORD_OWNER_DECISION',
        taskId: spec.taskId,
        ownerDecisionId: 'd-forged',
        ownerDecision: authenticatedOwnerDecision('d-forged'),
        requestId: 'adv-forged-intent-no-session',
      },
    });
    await fsp.mkdir(path.join(fixture.root, 'task-manager', 'owner-authorization-intents'), { recursive: true });
    await fsp.writeFile(
      path.join(fixture.root, 'task-manager', 'owner-authorization-intents', `${spec.taskId}.json`),
      `${JSON.stringify({
        kind: 'S5_OWNER_AUTHORIZATION_INTENT',
        taskId: spec.taskId,
        decisionId: 'd-forged',
        ownerUserId: 'owner-42',
        authorityClass: 'AUTHENTICATED_OWNER_DECISION',
      })}\n`,
    );
    const forgedIntentAndEnvelope = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'RECORD_OWNER_DECISION',
        taskId: spec.taskId,
        ownerDecisionId: 'd-forged',
        ownerDecision: authenticatedOwnerDecision('d-forged'),
        requestId: 'adv-forged-intent-envelope',
      },
    });
    assert.equal(forgedIntentNoSession.code, 'OWNER_SESSION_PROOF_REQUIRED');
    assert.equal(forgedIntentAndEnvelope.code, 'OWNER_SESSION_PROOF_REQUIRED');
    const authorizedFirst = await orch.authorizeOwnerExecution({
      requestId: 'gh-11',
      taskId: spec.taskId,
      ownerDecision: authenticatedOwnerDecision('d-live'),
    });
    assert.equal(authorizedFirst.ok, true, authorizedFirst.code);
    const taskFile = path.join(fixture.root, 'task-manager', 'tasks', 'tecp-s5-e2e-001.json');
    const receiptFile = path.join(fixture.root, 'task-manager', 'mailbox', 'gh-11.json');
    const logFile = path.join(fixture.root, 'control', 'authorization-decisions.jsonl');
    const task = JSON.parse(await fsp.readFile(taskFile, 'utf8'));
    const receipt = JSON.parse(await fsp.readFile(receiptFile, 'utf8'));
    task.pendingOwnerAuthorization = false;
    task.ownerAuthorization = { decisionId: 'forged-decision', action: 'AUTHORIZE' };
    receipt.executionAuthorized = true;
    receipt.ownerDecisionId = 'forged-decision';
    await fsp.writeFile(taskFile, `${JSON.stringify(task, null, 2)}\n`);
    await fsp.writeFile(receiptFile, `${JSON.stringify(receipt, null, 2)}\n`);
    await fsp.rm(logFile, { force: true });
    const forged = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'CORRELATE',
        taskId: spec.taskId,
        ownerDecisionId: 'forged-decision',
        sessionToken: ISOLATED_OWNER_SESSION_TOKEN,
        requestId: 'adv-forged',
      },
    });
    assert.equal(forged.code, 'OWNER_DECISION_LOG_REQUIRED');
    const forgedRecord = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'RECORD_OWNER_DECISION',
        taskId: spec.taskId,
        ownerDecisionId: 'forged-decision',
        requestId: 'adv-forged-record',
      },
    });
    assert.equal(forgedRecord.code, 'OWNER_SESSION_PROOF_REQUIRED');
    const forgedRecordEnvelope = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'RECORD_OWNER_DECISION',
        taskId: spec.taskId,
        ownerDecisionId: 'forged-decision',
        ownerDecision: authenticatedOwnerDecision('forged-decision'),
        requestId: 'adv-forged-record-envelope',
      },
    });
    assert.equal(forgedRecordEnvelope.code, 'OWNER_SESSION_PROOF_REQUIRED');
    const forgedAfterRecord = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'DISPATCH_LAUNCH',
        taskId: spec.taskId,
        ownerDecisionId: 'forged-decision',
        sessionToken: ISOLATED_OWNER_SESSION_TOKEN,
        requestId: 'adv-forged-dispatch',
      },
    });
    assert.equal(forgedAfterRecord.code, 'OWNER_DECISION_LOG_REQUIRED');
    task.ownerAuthorization = { decisionId: 'd-live', action: 'AUTHORIZE' };
    receipt.ownerDecisionId = 'd-live';
    await fsp.writeFile(taskFile, `${JSON.stringify(task, null, 2)}\n`);
    await fsp.writeFile(receiptFile, `${JSON.stringify(receipt, null, 2)}\n`);
    await fsp.writeFile(logFile, `${JSON.stringify({
      ok: true,
      authorized: true,
      decisionId: 'd-live',
      action: 'AUTHORIZE',
      taskId: spec.taskId,
      recordedBy: 'ROOT_BRIDGE',
    })}\n`);
    await fsp.chmod(logFile, 0o600);
    const forgedLog = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'CORRELATE',
        taskId: spec.taskId,
        ownerDecisionId: 'd-live',
        sessionToken: ISOLATED_OWNER_SESSION_TOKEN,
        requestId: 'adv-forged-log-no-root',
      },
    });
    assert.equal(forgedLog.ok, true, forgedLog.code);
    await fsp.writeFile(logFile, `${JSON.stringify({
      ok: true,
      authorized: true,
      decisionId: 'd-live',
      action: 'AUTHORIZE',
      taskId: spec.taskId,
    })}\n`);
    await fsp.chmod(logFile, 0o600);
    const callerWritableLog = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'CORRELATE',
        taskId: spec.taskId,
        ownerDecisionId: 'd-live',
        sessionToken: ISOLATED_OWNER_SESSION_TOKEN,
        requestId: 'adv-caller-log',
      },
    });
    assert.equal(callerWritableLog.code, 'OWNER_DECISION_LOG_REQUIRED');
    await fsp.writeFile(logFile, `${JSON.stringify({
      ok: true,
      authorized: true,
      decisionId: 'd-live',
      action: 'AUTHORIZE',
      taskId: spec.taskId,
      recordedBy: 'ROOT_BRIDGE',
    })}\n`);
    await fsp.chmod(logFile, 0o600);
    issues[0].body = JSON.stringify({ ...spec, goal: 'edited after authorize' });
    issues[0].updated_at = '2026-12-26T02:00:00Z';
    const editedAuth = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'CORRELATE',
        taskId: spec.taskId,
        ownerDecisionId: 'd-live',
        sessionToken: ISOLATED_OWNER_SESSION_TOKEN,
        requestId: 'adv-edited-body',
      },
    });
    assert.equal(editedAuth.code, 'REQUEST_EDIT_INVALIDATES_AUTHORIZATION');
    issues[0].body = JSON.stringify(spec);
    issues[0].updated_at = '2026-12-26T00:00:00Z';
    const missingRequestId = await handleBridgeRequest({
      peer: { uid },
      request: { op: 'CORRELATE', taskId: spec.taskId, ownerDecisionId: 'd-live' },
    });
    assert.equal(missingRequestId.code, 'BRIDGE_REQUEST_ID_REQUIRED');

    process.env.TECP_S5_GITHUB_API_BASE = 'http://example.invalid';
    const badBase = await handleBridgeRequest({
      peer: { uid },
      request: { op: 'POLL_MAILBOX', requestId: 'adv-base' },
    });
    assert.equal(badBase.code, 'API_BASE_OVERRIDE_FORBIDDEN');
    process.env.TECP_S5_GITHUB_API_BASE = `http://127.0.0.1:${port}`;

    await fsp.unlink(path.join(fixture.root, 'control', 'github-issues.token'));
    await fsp.symlink('/tmp/tecp-s5-not-a-credential', path.join(fixture.root, 'control', 'github-issues.token'));
    const symlinkCred = await handleBridgeRequest({
      peer: { uid },
      request: { op: 'POLL_MAILBOX', requestId: 'adv-symlink' },
    });
    assert.equal(symlinkCred.code, 'CREDENTIAL_SYMLINK_FORBIDDEN');
    await fsp.unlink(path.join(fixture.root, 'control', 'github-issues.token'));
    await fsp.writeFile(path.join(fixture.root, 'control', 'github-issues.token'), 'isolated-github-token\n');

    const wrongLinear = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'LINEAR_SEARCH',
        taskId: spec.taskId,
        ownerDecisionId: 'd-live',
        marker: 'TECP-TASK:tecp-s5-e2e-001',
        requestId: 'adv-linear',
      },
    });
    assert.equal(wrongLinear.found, false);
    linearNodes.push({
      id: 'lin-prefix',
      url: 'https://linear.example/prefix',
      title: 'TECP-TASK:tecp-s5-e2e-0010',
      description: 'TECP-TASK:tecp-s5-e2e-0010',
      team: { id: 'team-1' },
      project: { id: 'project-1' },
    });
    const prefixLinear = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'LINEAR_SEARCH',
        taskId: spec.taskId,
        ownerDecisionId: 'd-live',
        marker: 'TECP-TASK:tecp-s5-e2e-001',
        requestId: 'adv-linear-prefix',
      },
    });
    assert.equal(prefixLinear.found, false);
    linearNodes.push({
      id: 'lin-exact',
      url: 'https://linear.example/exact',
      title: 'TECP-TASK:tecp-s5-e2e-001',
      description: 'work\nTECP-TASK:tecp-s5-e2e-001',
      team: { id: 'team-1' },
      project: { id: 'project-1' },
    });
    const exactLinear = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'LINEAR_SEARCH',
        taskId: spec.taskId,
        ownerDecisionId: 'd-live',
        marker: 'TECP-TASK:tecp-s5-e2e-001',
        requestId: 'adv-linear-exact',
      },
    });
    assert.equal(exactLinear.found, true);
    assert.equal(exactLinear.externalId, 'lin-exact');
    linearNodes.splice(1);

    const [createA, createB] = await Promise.all([
      handleBridgeRequest({
        peer: { uid },
        request: {
          op: 'LINEAR_CREATE',
          taskId: spec.taskId,
          ownerDecisionId: 'd-live',
          title: 't',
          body: 'b',
          marker: 'TECP-TASK:tecp-s5-e2e-001',
          requestId: 'adv-linear-create-a',
        },
      }),
      handleBridgeRequest({
        peer: { uid },
        request: {
          op: 'LINEAR_CREATE',
          taskId: spec.taskId,
          ownerDecisionId: 'd-live',
          title: 't',
          body: 'b',
          marker: 'TECP-TASK:tecp-s5-e2e-001',
          requestId: 'adv-linear-create-b',
        },
      }),
    ]);
    assert.equal(linearCreates, 1);
    assert.equal([createA.ok, createB.ok].filter(Boolean).length >= 1, true);
    const retryUnknown = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'LINEAR_CREATE',
        taskId: spec.taskId,
        ownerDecisionId: 'd-live',
        title: 't',
        body: 'b',
        marker: 'TECP-TASK:tecp-s5-e2e-001',
        requestId: 'adv-linear-create-c',
      },
    });
    assert.equal(retryUnknown.replay === true || retryUnknown.ok === true, true);
    assert.equal(linearCreates, 1);
    await fsp.rm(path.join(fixture.root, 'task-manager', 'outbound-mutations.jsonl'), { force: true });
    await fsp.rm(path.join(fixture.root, 'task-manager', 'bridge-mutation-locks'), { recursive: true, force: true });
    const journalStillHeld = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'LINEAR_CREATE',
        taskId: spec.taskId,
        ownerDecisionId: 'd-live',
        title: 't',
        body: 'b',
        marker: 'TECP-TASK:tecp-s5-e2e-001',
        requestId: 'adv-linear-create-after-tm-delete',
      },
    });
    assert.equal(journalStillHeld.replay === true || journalStillHeld.ok === true, true);
    assert.equal(linearCreates, 1);
    const controlJournal = path.join(fixture.root, 'control', 'outbound-mutations.jsonl');
    assert.equal(await fsp.stat(controlJournal).then(() => true, () => false), true);

    const wrongNumber = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'DELIVER_RESULT',
        taskId: spec.taskId,
        ownerDecisionId: 'd-live',
        githubIssueId: '9001',
        githubIssueNumber: 99,
        sessionToken: ISOLATED_OWNER_SESSION_TOKEN,
        result: { summary: 'nope' },
        requestId: 'adv-number',
      },
    });
    assert.equal(wrongNumber.ok, false);

    const accepted = JSON.parse(await fsp.readFile(taskFile, 'utf8'));
    accepted.status = 'OWNER_ACCEPTED';
    await fsp.writeFile(taskFile, `${JSON.stringify(accepted, null, 2)}\n`);
    const forgedAcceptDeliver = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'DELIVER_RESULT',
        taskId: spec.taskId,
        ownerDecisionId: 'd-live',
        githubIssueId: '9001',
        githubIssueNumber: 11,
        sessionToken: ISOLATED_OWNER_SESSION_TOKEN,
        result: { summary: 'nope' },
        requestId: 'adv-forged-accept',
      },
    });
    assert.equal(forgedAcceptDeliver.code, 'DELIVER_REQUIRES_INDEPENDENT_OWNER_RESULT');
    const failedTask = JSON.parse(await fsp.readFile(taskFile, 'utf8'));
    failedTask.status = 'FAILED';
    await fsp.writeFile(taskFile, `${JSON.stringify(failedTask, null, 2)}\n`);
    const failedDeliver = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'DELIVER_RESULT',
        taskId: spec.taskId,
        ownerDecisionId: 'd-live',
        githubIssueId: '9001',
        githubIssueNumber: 11,
        sessionToken: ISOLATED_OWNER_SESSION_TOKEN,
        result: { summary: 'failed' },
        requestId: 'adv-failed-deliver',
      },
    });
    assert.equal(failedDeliver.code, 'DELIVER_REQUIRES_TERMINAL_OWNER_RESULT');
    const failedArchive = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'ARCHIVE_EVIDENCE',
        taskId: spec.taskId,
        ownerDecisionId: 'd-live',
        requestId: 'adv-failed-archive',
      },
    });
    assert.equal(failedArchive.code, 'ARCHIVE_REQUIRES_INDEPENDENT_OWNER_RESULT');
    const runningTask = JSON.parse(await fsp.readFile(taskFile, 'utf8'));
    runningTask.status = 'RUNNING';
    await fsp.writeFile(taskFile, `${JSON.stringify(runningTask, null, 2)}\n`);
    const recoverArchive = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'ARCHIVE_EVIDENCE',
        taskId: spec.taskId,
        ownerDecisionId: 'd-live',
        sessionToken: ISOLATED_OWNER_SESSION_TOKEN,
        requestId: 'adv-recover-archive',
      },
    });
    assert.equal(recoverArchive.ok, true, recoverArchive.code);
    const acceptedAgain = JSON.parse(await fsp.readFile(taskFile, 'utf8'));
    acceptedAgain.status = 'OWNER_ACCEPTED';
    await fsp.writeFile(taskFile, `${JSON.stringify(acceptedAgain, null, 2)}\n`);
    const forgedResultEnvelope = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'RECORD_OWNER_RESULT',
        taskId: spec.taskId,
        ownerDecisionId: 'd-accept',
        authorizeDecisionId: 'd-live',
        ownerDecision: authenticatedOwnerDecision('d-accept', 'ACCEPT'),
        requestId: 'adv-forged-result-envelope',
      },
    });
    assert.equal(forgedResultEnvelope.code, 'OWNER_SESSION_PROOF_REQUIRED');
    const recordedAccept = await recordOwnerAccept(spec.taskId, 'd-live', 'adv-accept');
    assert.equal(recordedAccept.ok, true, recordedAccept.code);
    issues[0].updated_at = '2026-12-26T03:00:00Z';
    const afterCommentTs = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'ARCHIVE_EVIDENCE',
        taskId: spec.taskId,
        ownerDecisionId: 'd-live',
        requestId: 'adv-archive-after-comment-ts',
      },
    });
    assert.equal(afterCommentTs.ok, true, afterCommentTs.code);
    const secretDeliver = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'DELIVER_RESULT',
        taskId: spec.taskId,
        ownerDecisionId: 'd-live',
        githubIssueId: '9001',
        githubIssueNumber: 11,
        sessionToken: ISOLATED_OWNER_SESSION_TOKEN,
        result: { summary: 'token ghp_abcdefghijklmnopqrstuvwxyz1234' },
        requestId: 'adv-secret',
      },
    });
    assert.equal(secretDeliver.code, 'SANITIZED_RESPONSE_BLOCKED');

    const acceptedTask = JSON.parse(await fsp.readFile(taskFile, 'utf8'));
    acceptedTask.status = 'PENDING';
    acceptedTask.lease = null;
    await fsp.writeFile(taskFile, `${JSON.stringify(acceptedTask, null, 2)}\n`);
    await fsp.mkdir(path.join(fixture.root, 'task-manager', 'dispatch-intents'), { recursive: true });
    await fsp.writeFile(
      path.join(fixture.root, 'task-manager', 'dispatch-intents', 'tecp-s5-e2e-001.json'),
      `${JSON.stringify({ kind: 'S5_DISPATCH_INTENT', taskId: 'tecp-s5-e2e-001' })}\n`,
    );
    const forgedIntentLaunch = await launchAuthorizedSlotSession({ taskId: spec.taskId });
    assert.equal(forgedIntentLaunch.code, 'DISPATCH_AUTHORIZATION_REQUIRED');
    await writeRootDispatchAuthorization(fixture, spec.taskId);
    await writeE2eInstruction(fixture, spec.taskId);
    const [launchA, launchB] = await Promise.all([
      launchAuthorizedSlotSession({
        taskId: spec.taskId,
        spawnImpl: () => ({
          stdout: { on() {} },
          stderr: { on() {} },
          on(event, cb) { if (event === 'close') cb(0); },
        }),
      }),
      launchAuthorizedSlotSession({
        taskId: spec.taskId,
        spawnImpl: () => ({
          stdout: { on() {} },
          stderr: { on() {} },
          on(event, cb) { if (event === 'close') cb(0); },
        }),
      }),
    ]);
    const launchCodes = [launchA.code, launchB.code];
    assert.equal(launchCodes.includes('DUPLICATE_DISPATCH_REJECTED'), true);
    assert.equal(launchCodes.includes('SLOT_PROCESS_EXITED'), true);
    assert.equal([launchA.sessionEstablished, launchB.sessionEstablished].some(Boolean), false);

    await fsp.rm(path.join(fixture.root, 'control', 'slot-launches'), { recursive: true, force: true });
    await fsp.rm(path.join(fixture.root, 'control', 'slot-locks'), { recursive: true, force: true });
    const hangingLaunch = await launchAuthorizedSlotSession({
      taskId: spec.taskId,
      spawnImpl: () => ({
        pid: process.pid,
        stdout: { on() {} },
        stderr: { on() {} },
        on() {},
        unref() {},
      }),
    });
    assert.equal(hangingLaunch.code, 'SLOT_PROCESS_STARTED');
    await fsp.rm(path.join(fixture.root, 'task-manager', 'slot-launches'), { recursive: true, force: true });
    await fsp.rm(path.join(fixture.root, 'task-manager', 'slot-locks'), { recursive: true, force: true });
    const relaunchAfterCallerDelete = await launchAuthorizedSlotSession({
      taskId: spec.taskId,
      spawnImpl: () => ({
        pid: process.pid,
        stdout: { on() {} },
        stderr: { on() {} },
        on() {},
        unref() {},
      }),
    });
    assert.equal(relaunchAfterCallerDelete.code, 'DUPLICATE_DISPATCH_REJECTED');
    assert.equal(
      await fsp.stat(path.join(fixture.root, 'control', 'slot-launches', `${spec.taskId}.json`)).then(() => true, () => false),
      true,
    );

    await fsp.writeFile(path.join(fixture.root, 'wrapper', 'tecp-s5-exec'), '#!/bin/bash\necho substituted\n');
    const substituted = await handleBridgeRequest({
      peer: { uid },
      request: {
        op: 'ARCHIVE_EVIDENCE',
        taskId: spec.taskId,
        ownerDecisionId: 'd-live',
        requestId: 'adv-wrapper',
      },
    });
    assert.equal(substituted.ok, false);
    assert.equal(['DENY_FROZEN_MANIFEST_MISMATCH', 'STALE_INSTALLATION_BASELINE'].includes(substituted.code), true);
  } finally {
    mock.close();
    sessionVerifier.close();
  }
});

test('frozen manifest denies Node identity mismatch and other field tampering', async () => {
  const fixture = makeIsolatedRoot();
  writeInstallationBaseline({
    filePath: installationBaselinePath(s5RuntimePaths()),
    sourceCommitSha: fixture.baseline,
    sourceTreeDigest: 'c'.repeat(64),
  });
  freezeAndSign(fixture, [{ taskId: 'tecp-s5-e2e-001', fileAllowlist: [logical('s5-ops/e2e-001.txt')] }]);
  const manifestPath = path.join(fixture.root, 'control', 'frozen-prestart-manifest.json');
  const original = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const expected = hashFrozenManifest(original);
  const matching = verifyFrozenPrestartManifest(expected);
  assert.equal(matching.ok, true, matching.code);

  original.nodeBinPath = '/usr/local/lib/tecp-s5/node/bin/node';
  original.nodeBinBytes = 1;
  await fsp.writeFile(manifestPath, `${JSON.stringify(original, null, 2)}\n`);
  const mismatched = verifyFrozenPrestartManifest(expected);
  assert.equal(mismatched.ok, false);
  assert.equal(mismatched.code, 'DENY_FROZEN_MANIFEST_MISMATCH');

  freezeAndSign(fixture, [{ taskId: 'tecp-s5-e2e-001', fileAllowlist: [logical('s5-ops/e2e-001.txt')] }]);
  const restored = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const restoredHash = hashFrozenManifest(restored);
  restored.rule01Sha256 = '0'.repeat(64);
  await fsp.writeFile(manifestPath, `${JSON.stringify(restored, null, 2)}\n`);
  const tampered = verifyFrozenPrestartManifest(restoredHash);
  assert.equal(tampered.ok, false);
  assert.equal(tampered.code, 'DENY_FROZEN_MANIFEST_MISMATCH');
  assert.equal(buildFrozenPrestartManifest().nodeBinPath, process.execPath);
});
