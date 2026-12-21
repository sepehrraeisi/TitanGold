import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, it, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve, sep } from 'node:path';

import { OPS_PILOT_B6_LIVE_ELIGIBILITY,
  ONE_SHOT_STATES,
  OPS_PILOT_APPROVED_TEST_ACTIONS,
  OPS_PILOT_DB_EXECUTION_AUTHORIZED,
  OPS_PILOT_HARNESS_CHECKPOINT,
  OPS_PILOT_HARNESS_DECISIONS,
  OPS_PILOT_HARNESS_MARKER_MAGIC,
  OPS_PILOT_HARNESS_MARKER_NAME,
  OPS_PILOT_HARNESS_ROOT_PREFIX,
  OPS_PILOT_OWNER_RUNNER_ARGV_MARKER,
  OPS_PILOT_PINNED_MAIN_SHA,
  OPS_PILOT_REQUIRED_PG_VERSION,
  OPS_PILOT_TIER3_AUTHORIZED,
  POSTMASTER_STATUS,
  TIER3_ACTIVATION_AUTHORITY,
  TIER3_FINAL_EXECUTION_CONTRACT,
  TIER3_READINESS_VERDICTS,
  TIER3_REQUIRED_ADDITIONAL_PATHS,
  TIER3_REQUIRED_EXTERNAL_TRUST_COMPONENTS,
  activateOwnerControlledLocalRunnerOneShot,
  assertApprovedSuiteAllowlist,
  assertHarnessSourceHasNoEagerPgImport,
  assertNoSymlink,
  assertPathInsideRoot,
  assertVerifiedHarnessPaths,
  buildInitdbArgs,
  buildPgCtlStartArgs,
  buildPgCtlStopArgs,
  cancelOwnerOneShotTicket,
  cleanupDisposableOpsPilotCluster,
  createDisposableOpsPilotClient,
  resolveOpsPilotPgClientDependency,
  endOwnedClusterClient,
  isValidatedSuccessfulOwnedClientEnd,
  isOwnedClusterClient,
  isOwnedConnectedClusterClient,
  assertHarnessSourceHasOwnedClientConnectBeforeLatch,
  assertHarnessSourceHasClientEndBeforePostgresStop,
  createDisposableOpsPilotClusterController,
  createInertOfflineOneShotTicketForTests,
  createPrivilegedTier3ActivationHandleForTests,
  createRunnerOfflineSuiteGrantForTests,
  detectPostgresVersion,
  evaluateIndependentOwnerCapability,
  evaluateLiveRepositoryHeadBinding,
  evaluateLiveSpawnAuthorizationFromOwnerCapability,
  evaluateOpsPilotHarnessSafety,
  evaluateOwnerControlledLocalRunnerEvidence,
  evaluateTier3FinalExecutionReadiness,
  endAllOwnedClusterClients,
  listRegisteredOwnedClients,
  getOwnedClientAccounting,
  OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
  OPS_PILOT_B6_CAPABILITY_PURPOSE,
  OPS_PILOT_LIVE_VENUE,
  createLiveCapabilityGatedOneShotTicket,
  createTestOnlyGitHeadObservationFixture,
  observeCanonicalRepositoryHeadSha,
  isLiveSuiteExecutionAuthority,
  assertLiveSuiteExecutionAuthorityForSuite,
  LIVE_SUITE_EXECUTION_AUTHORITY_PROOF_CLASS,
  createLiveSuiteExecutionAuthority,
  getOwnerOneShotTicketView,
  inspectPostmasterStatus,
  isActiveOwnerOneShotTicket,
  isOwnedDisposableOpsPilotClusterController,
  isOwnerOneShotTicket,
  isRunnerOfflineSuiteGrant,
  planOwnedUnixSocketClientConfig,
  planPostgresVersionProbe,
  startDisposableOpsPilotCluster,
  stopClusterAndProveTerminated,
  stopDisposableOpsPilotCluster,
  writeHarnessMarker,
} from '../src/disposableOpsPilotDbHarness.js';
import {
  OWNER_RUNNER_DECISIONS,
  evaluateLiveExecuteClosureGate,
  getRunnerImportSideEffectsReport,
  invokeOwnerControlledTier3LocalRunner,
  isDirectCliEntrypoint,
} from '../scripts/ownerControlledTier3LocalRunner.js';
import '../scripts/s2Tier3OwnerCapabilityVerifier.js';
import {
  S2_OWNER_CAPABILITY_ISSUER_SIMIN,
  S2_OWNER_CAPABILITY_ISSUER_B6,
  S2_OWNER_CAPABILITY_PURPOSE_SIMIN,
  S2_OWNER_CAPABILITY_PURPOSE_B6,
  S2_OWNER_CAPABILITY_VENUE_SIMIN,
  admitB6NonConsumingCapability,
  __testOnlyCreateS2Tier3OwnerCapabilityVerifierDeps,
  __testOnlyRegisterOwnerPublicKeyForVerification,
  __testOnlyResetS2Tier3OwnerCapabilityRegistries,
  __testOnlyMintB6VerifierIssuedCapability,
  isVerifierIssuedCapabilityProvenance,
  getVerifierIssuedCapabilityTrustClass,
  verifyS2Tier3OwnerCapabilityArtifact,
} from '../scripts/s2Tier3OwnerCapabilityVerifier.js';
import { B6_SUITE_PATH } from '../src/b6OwnerAuthorizedDisposableMutationRuntime.js';
import { generateKeyPairSync, sign } from 'node:crypto';

const __dirname = dirname(fileURLToPath(import.meta.url));
const HARNESS_SRC = join(__dirname, '../src/disposableOpsPilotDbHarness.js');

function makeClock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    advance(ms) { now += ms; },
  };
}

function inertSpawner() {
  const calls = [];
  return {
    calls,
    spawnSyncFn(bin, args) {
      // Closure-bound: safe when extracted as request.spawnSyncFn without .bind(this).
      calls.push({ bin, args: [...args] });
      if (String(bin).endsWith('postgres') && args[0] === '--version') {
        return { status: 0, stdout: 'postgres (PostgreSQL) 14.24 (Ubuntu)\n', stderr: '' };
      }
      return { status: 0, stdout: 'ok\n', stderr: '' };
    },
  };
}

function withIsolatedDisposableFixture(run) {
  const root = mkdtempSync(join(tmpdir(), `${OPS_PILOT_HARNESS_ROOT_PREFIX}p1cov-`));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir);
  try {
    return run(root, dataDir);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('S2 disposableOpsPilotDbHarness Tier-3 final execution readiness offline safety', () => {
  it('1) source contract allow without Tier-3/DB execution', () => {
    const result = evaluateOpsPilotHarnessSafety(
      { explicitNonProd: true, dataDir: '/tmp/disposable-ops-pilot' },
      { NODE_ENV: 'test' },
    );
    assert.equal(result.ok, true);
    assert.equal(result.dbExecutionAuthorized, false);
    assert.equal(result.tier3Authorized, false);
    assert.equal(result.requiredPgVersion, OPS_PILOT_REQUIRED_PG_VERSION);
    assert.equal(result.tier3ActivationAuthority, TIER3_ACTIVATION_AUTHORITY);
    assert.equal(OPS_PILOT_DB_EXECUTION_AUTHORIZED, false);
    assert.equal(OPS_PILOT_TIER3_AUTHORIZED, false);
    assert.equal(OPS_PILOT_HARNESS_CHECKPOINT, 'S2_TIER3_FINAL_EXECUTION_READINESS');
    assert.equal(OPS_PILOT_PINNED_MAIN_SHA, 'ee26aa367475c0002b077bd0ae02838ce8c055e6');
    assert.deepEqual([...OPS_PILOT_APPROVED_TEST_ACTIONS], [
      'tecp-ops-persistence/test/cp2DbFencingDurability.test.js',
      'tecp-ops-persistence/test/cp2DbDispatcherIntegration.test.js',
    ]);
    assert.equal(TIER3_FINAL_EXECUTION_CONTRACT.pinnedMainSha, OPS_PILOT_PINNED_MAIN_SHA);
    assert.equal(TIER3_FINAL_EXECUTION_CONTRACT.liveDbExecutionAuthorized, false);
    assert.equal(TIER3_FINAL_EXECUTION_CONTRACT.executableLaunchCommand, null);
  });

  it('2) DATABASE_URL / PG* / TCP / remote / caller pg bin denied', () => {
    assert.equal(
      evaluateOpsPilotHarnessSafety(
        { explicitNonProd: true },
        { NODE_ENV: 'test', DATABASE_URL: 'postgres://x' },
      ).decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_ENV_DATABASE_URL,
    );
    assert.equal(
      evaluateOpsPilotHarnessSafety(
        { explicitNonProd: true },
        { NODE_ENV: 'test', PGHOST: '127.0.0.1' },
      ).decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_ENV_DATABASE_URL,
    );
    assert.equal(
      evaluateOpsPilotHarnessSafety(
        { explicitNonProd: true, host: '127.0.0.1' },
        { NODE_ENV: 'test' },
      ).decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_TCP_HOST,
    );
    assert.equal(
      evaluateOpsPilotHarnessSafety(
        { explicitNonProd: true, remote: true },
        { NODE_ENV: 'test' },
      ).decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_UNSAFE_FALLBACK,
    );
    assert.equal(
      evaluateOpsPilotHarnessSafety(
        { explicitNonProd: true, pgBinDir: '/tmp/evil/bin' },
        { NODE_ENV: 'test' },
      ).decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_UNSAFE_PG_TARGET,
    );
  });

  it('3) production env and missing nonprod flag denied', () => {
    assert.equal(
      evaluateOpsPilotHarnessSafety({}, { NODE_ENV: 'production' }).decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_PRODUCTION_ENV,
    );
    assert.equal(
      evaluateOpsPilotHarnessSafety({}, { NODE_ENV: 'test' }).decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_MISSING_EXPLICIT_NONPROD_FLAG,
    );
  });

  it('4) caller boolean / env flip is not Tier-3 authority', () => {
    assert.equal(
      evaluateOpsPilotHarnessSafety(
        { explicitNonProd: true, tier3Authorized: true },
        { NODE_ENV: 'test' },
      ).decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_CALLER_BOOLEAN_ACTIVATION,
    );
    assert.equal(
      evaluateOpsPilotHarnessSafety(
        { explicitNonProd: true, authorizeTier3: true },
        { NODE_ENV: 'test', TITANGOLD_TECP_OPS_S2_TIER3: '1' },
      ).decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_CALLER_BOOLEAN_ACTIVATION,
    );
  });

  it('5) lifecycle entrypoints deny without one-shot; zero postgres actions', async () => {
    const cfg = { explicitNonProd: true, dataDir: '/tmp/disposable-ops-pilot' };
    const env = { NODE_ENV: 'test' };
    for (const fn of [
      detectPostgresVersion,
      startDisposableOpsPilotCluster,
      stopDisposableOpsPilotCluster,
      createDisposableOpsPilotClient,
      cleanupDisposableOpsPilotCluster,
    ]) {
      const result = await fn(cfg, env);
      assert.equal(result.ok, false);
      assert.equal(result.postgresActions, 0);
      assert.ok([
        OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_DISABLED,
        OPS_PILOT_HARNESS_DECISIONS.DENY_WEAKSET_NOT_OWNER_AUTHORITY,
        OPS_PILOT_HARNESS_DECISIONS.DENY_LIFECYCLE_WITHOUT_OWNERSHIP,
      ].includes(result.decision), result.decision);
    }
  });

  it('6) no eager pg import; argv builders deterministic and socket-only', () => {
    const src = readFileSync(HARNESS_SRC, 'utf8');
    const check = assertHarnessSourceHasNoEagerPgImport(src);
    assert.equal(check.ok, true);
    assert.equal(/from ['"]pg['"]/.test(src), false);
    assert.equal(/require\(\s*['"]pg['"]\s*\)/.test(src), false);

    const initArgs = buildInitdbArgs({
      dataDir: '/tmp/tecp-ops-pilot-s2-xyz/data',
      pwfile: '/tmp/tecp-ops-pilot-s2-xyz/pwfile',
    });
    assert.ok(initArgs.includes('-D'));
    assert.ok(!initArgs.some((a) => String(a).includes(';')));
    assert.equal(initArgs.includes('--encoding=UTF8'), true);
    assert.equal(initArgs.includes('--locale=C.utf8'), true);
    assert.equal(initArgs.includes('--locale=C'), false);
    assert.equal(initArgs.filter((a) => String(a).startsWith('--locale=')).length, 1);

    const startArgs = buildPgCtlStartArgs({
      dataDir: '/tmp/tecp-ops-pilot-s2-xyz/data',
      logFile: '/tmp/tecp-ops-pilot-s2-xyz/pg.log',
      socketDir: '/tmp/tecp-ops-pilot-s2-xyz/socket',
      socketPort: 56123,
    });
    assert.ok(startArgs.some((a) => String(a).includes('listen_addresses=')));
    assert.ok(startArgs.some((a) => String(a).includes('unix_socket_directories=')));
    assert.deepEqual(buildPgCtlStopArgs('/tmp/tecp-ops-pilot-s2-xyz/data').slice(-1), ['stop']);

    const probe = planPostgresVersionProbe();
    assert.equal(probe.args[0], '--version');
    assert.match(probe.bin, /\/usr\/lib\/postgresql\/14\/bin\/postgres$/);

    const clientPlan = planOwnedUnixSocketClientConfig({
      socketDir: '/tmp/tecp-ops-pilot-s2-xyz/socket',
      socketPort: 56123,
    });
    assert.equal(clientPlan.host, '/tmp/tecp-ops-pilot-s2-xyz/socket');
    assert.equal(clientPlan.connectionStringForbidden, true);

    assert.equal(
      assertPathInsideRoot('/tmp/tecp-ops-pilot-s2-a', '/tmp/tecp-ops-pilot-s2-a/data'),
      '/tmp/tecp-ops-pilot-s2-a/data',
    );
    assert.throws(() => assertPathInsideRoot('/tmp/tecp-ops-pilot-s2-a', '/etc/passwd'));
  });

  it('7) WeakSet public factory cannot activate Owner one-shot or start', async () => {
    const handle = createPrivilegedTier3ActivationHandleForTests({
      proofClass: 'TEST_ONLY_TIER3_ACTIVATION_HANDLE',
      explicitNonProd: true,
    });
    assert.equal(handle.authorizesOneShot, false);
    const evidence = evaluateOwnerControlledLocalRunnerEvidence({
      treatWeakSetAsOwnerAuthority: true,
      tier3ActivationHandle: handle,
    });
    assert.equal(evidence.decision, OPS_PILOT_HARNESS_DECISIONS.DENY_PUBLIC_FACTORY_AS_OWNER);

    const controller = createDisposableOpsPilotClusterController({
      explicitNonProd: true,
      tier3ActivationHandle: handle,
    }, { NODE_ENV: 'test' });
    assert.equal(controller.ok, false);
    assert.equal(
      controller.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_WEAKSET_NOT_OWNER_AUTHORITY,
    );

    const started = await startDisposableOpsPilotCluster({
      explicitNonProd: true,
      tier3ActivationHandle: handle,
    }, { NODE_ENV: 'test' });
    assert.equal(started.ok, false);
    assert.equal(started.postgresActions, 0);
  });

  it('8) Owner invocation without argv marker is NOT_VERIFIABLE / fail-closed', () => {
    const result = evaluateOwnerControlledLocalRunnerEvidence({
      repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
      approvedActions: [...OPS_PILOT_APPROVED_TEST_ACTIONS],
      executablePath: process.execPath,
      harnessModulePath: HARNESS_SRC,
      affirmSameUidLimitationsAccepted: true,
    }, { argv: ['node', '--test', OPS_PILOT_APPROVED_TEST_ACTIONS[0]] });
    assert.equal(result.ok, false);
    assert.equal(
      result.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_OWNER_INVOCATION_NOT_VERIFIABLE,
    );
    assert.equal(result.ownerInvocationIndependentlyVerifiable, false);
    assert.equal(result.exactScopeInsufficientForStandaloneEntrypoint, true);

    const activated = activateOwnerControlledLocalRunnerOneShot({
      repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
      approvedActions: [...OPS_PILOT_APPROVED_TEST_ACTIONS],
      executablePath: process.execPath,
      harnessModulePath: HARNESS_SRC,
      affirmSameUidLimitationsAccepted: true,
      ownerControlledLocalRunnerInvocation: true,
    }, { argv: ['node', '--test', OPS_PILOT_APPROVED_TEST_ACTIONS[0]] });
    assert.equal(activated.ok, false);
    assert.equal(
      activated.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_OWNER_INVOCATION_NOT_VERIFIABLE,
    );
  });

  it('9) wrong SHA / executable / unapproved action / TTL denied', () => {
    const baseArgv = [
      'node',
      OPS_PILOT_OWNER_RUNNER_ARGV_MARKER,
      '--test',
      OPS_PILOT_APPROVED_TEST_ACTIONS[0],
      OPS_PILOT_APPROVED_TEST_ACTIONS[1],
    ];
    const deps = {
      argv: baseArgv,
      execPath: process.execPath,
      getuid: () => 1000,
    };
    assert.equal(
      evaluateOwnerControlledLocalRunnerEvidence({
        repositorySha: 'deadbeef',
        approvedActions: [...OPS_PILOT_APPROVED_TEST_ACTIONS],
        executablePath: process.execPath,
        harnessModulePath: HARNESS_SRC,
        affirmSameUidLimitationsAccepted: true,
        executionPrincipal: 1000,
      }, deps).decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_WRONG_REPOSITORY_SHA,
    );
    assert.equal(
      evaluateOwnerControlledLocalRunnerEvidence({
        repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
        approvedActions: [...OPS_PILOT_APPROVED_TEST_ACTIONS],
        executablePath: '/tmp/evil-node',
        harnessModulePath: HARNESS_SRC,
        affirmSameUidLimitationsAccepted: true,
        executionPrincipal: 1000,
      }, deps).decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_WRONG_EXECUTABLE_IDENTITY,
    );
    assert.equal(
      evaluateOwnerControlledLocalRunnerEvidence({
        repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
        approvedActions: ['tecp-ops-persistence/test/not-approved.test.js'],
        executablePath: process.execPath,
        harnessModulePath: HARNESS_SRC,
        affirmSameUidLimitationsAccepted: true,
        executionPrincipal: 1000,
      }, deps).decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_UNAPPROVED_TEST_ACTION,
    );
    assert.equal(
      evaluateOwnerControlledLocalRunnerEvidence({
        repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
        approvedActions: [...OPS_PILOT_APPROVED_TEST_ACTIONS],
        executablePath: process.execPath,
        harnessModulePath: HARNESS_SRC,
        affirmSameUidLimitationsAccepted: true,
        executionPrincipal: 1000,
        ttlMs: 999999999,
      }, deps).decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_INVALID_CONFIG,
    );
  });

  it('10) ARGV marker / env / boolean cannot independently authorize Owner one-shot or DB', () => {
    const argv = [
      process.execPath,
      OPS_PILOT_OWNER_RUNNER_ARGV_MARKER,
      '--test',
      OPS_PILOT_APPROVED_TEST_ACTIONS[0],
      OPS_PILOT_APPROVED_TEST_ACTIONS[1],
    ];
    const deps = {
      argv,
      execPath: process.execPath,
      getuid: () => 1000,
      clock: makeClock(),
    };
    const liveDenied = activateOwnerControlledLocalRunnerOneShot({
      repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
      approvedActions: [...OPS_PILOT_APPROVED_TEST_ACTIONS],
      executablePath: process.execPath,
      harnessModulePath: HARNESS_SRC,
      affirmSameUidLimitationsAccepted: true,
      executionPrincipal: 1000,
      authorizeLivePostgresSpawn: true,
    }, deps);
    assert.equal(liveDenied.ok, false);
    assert.equal(
      liveDenied.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_DB_EXECUTION_NOT_AUTHORIZED,
    );

    const evidence = evaluateOwnerControlledLocalRunnerEvidence({
      repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
      approvedActions: [...OPS_PILOT_APPROVED_TEST_ACTIONS],
      executablePath: process.execPath,
      harnessModulePath: HARNESS_SRC,
      affirmSameUidLimitationsAccepted: true,
      executionPrincipal: 1000,
    }, deps);
    assert.equal(evidence.ok, false);
    assert.equal(
      evidence.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_ARGV_ONLY_AUTHORIZATION,
    );
    assert.equal(evidence.ownerAuthenticationProven, false);
    assert.equal(evidence.ownerInvocationIndependentlyVerifiable, false);

    const activated = activateOwnerControlledLocalRunnerOneShot({
      repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
      approvedActions: [...OPS_PILOT_APPROVED_TEST_ACTIONS],
      executablePath: process.execPath,
      harnessModulePath: HARNESS_SRC,
      affirmSameUidLimitationsAccepted: true,
      executionPrincipal: 1000,
    }, deps);
    assert.equal(activated.ok, false);
    assert.equal(
      activated.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_OWNER_AUTHENTICATION_UNPROVEN,
    );
    assert.equal(activated.ticket, undefined);

    assert.equal(
      evaluateOwnerControlledLocalRunnerEvidence({
        ownerAuthorizedByBoolean: true,
      }, deps).decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_CALLER_BOOLEAN_ACTIVATION,
    );
    assert.equal(
      evaluateOwnerControlledLocalRunnerEvidence({
        envAuthorized: true,
      }, deps).decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_CALLER_BOOLEAN_ACTIVATION,
    );
  });

  it('11) one-shot replay, TTL expiry, and cancellation fail closed', async () => {
    const clock = makeClock();
    const ticket = createInertOfflineOneShotTicketForTests({
      proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
      explicitNonProd: true,
      ttlMs: 1000,
    }, { clock });
    assert.equal(getOwnerOneShotTicketView(ticket, clock).state, ONE_SHOT_STATES.ACTIVE_TEST_ONLY);

    const spawner = inertSpawner();
    const controller = createDisposableOpsPilotClusterController({
      explicitNonProd: true,
      ownerOneShotTicket: ticket,
      spawnSyncFn: spawner.spawnSyncFn.bind(spawner),
      clock,
      inspectFn: () => ({ status: 'STOPPED', reason: 'inert' }),
      stopFn: () => ({ status: 0 }),
    }, { NODE_ENV: 'test' });
    assert.equal(controller.kind, 'DISPOSABLE_OPS_PILOT_CLUSTER_CONTROLLER');
    const prepared = await controller.prepare();
    assert.equal(prepared.ok, true);
    const started = await controller.start();
    assert.equal(started.ok, true);
    assert.ok(started.postgresActions >= 1);
    assert.equal(started.inert, true);

    const replay = await controller.start();
    assert.equal(replay.ok, false);
    assert.ok([
      OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_REPLAY,
      OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_DISABLED,
    ].includes(replay.decision));

    await controller.cleanup();

    const clock2 = makeClock();
    const expiring = createInertOfflineOneShotTicketForTests({
      proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
      explicitNonProd: true,
      ttlMs: 50,
    }, { clock: clock2 });
    clock2.advance(100);
    const expired = createDisposableOpsPilotClusterController({
      explicitNonProd: true,
      ownerOneShotTicket: expiring,
      clock: clock2,
    }, { NODE_ENV: 'test' });
    assert.equal(expired.ok, false);
    assert.equal(expired.decision, OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_EXPIRED);

    const clock3 = makeClock();
    const cancellable = createInertOfflineOneShotTicketForTests({
      proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
      explicitNonProd: true,
    }, { clock: clock3 });
    cancelOwnerOneShotTicket(cancellable, clock3);
    const cancelled = createDisposableOpsPilotClusterController({
      explicitNonProd: true,
      ownerOneShotTicket: cancellable,
      clock: clock3,
    }, { NODE_ENV: 'test' });
    assert.equal(cancelled.ok, false);
    assert.equal(cancelled.decision, OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_CANCELLED);
  });

  it('12) inert ticket without fake spawner cannot live-start; consumes; prepare is one-shot', async () => {
    const clock = makeClock();
    const ticket = createInertOfflineOneShotTicketForTests({
      proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
      explicitNonProd: true,
    }, { clock });
    assert.equal(Object.isFrozen(ticket), true);
    assert.throws(() => {
      ticket.liveSpawnPermitted = true;
    });
    assert.throws(() => {
      ticket.consumed = false;
    });

    const controller = createDisposableOpsPilotClusterController({
      explicitNonProd: true,
      ownerOneShotTicket: ticket,
      clock,
    }, { NODE_ENV: 'test' });
    const prepared = await controller.prepare();
    assert.equal(prepared.ok, true);
    const preparedAgain = await controller.prepare();
    assert.equal(preparedAgain.ok, false);
    assert.equal(
      preparedAgain.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_PREPARE_ALREADY_USED,
    );

    const secondController = createDisposableOpsPilotClusterController({
      explicitNonProd: true,
      ownerOneShotTicket: ticket,
      clock,
    }, { NODE_ENV: 'test' });
    const secondPrepare = await secondController.prepare();
    assert.equal(secondPrepare.ok, false);
    assert.equal(
      secondPrepare.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_PREPARE_ALREADY_USED,
    );

    const started = await controller.start();
    assert.equal(started.ok, false);
    assert.equal(
      started.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_DB_EXECUTION_NOT_AUTHORIZED,
    );
    assert.equal(started.postgresActions, 0);
    assert.ok(started.plannedArgs?.initdbArgs);
    assert.equal(isActiveOwnerOneShotTicket(ticket, clock), false);
    await controller.cleanup();
  });

  it('13) assertPathInsideRoot rejects canonical path escape', () => {
    assert.throws(
      () => assertPathInsideRoot('/tmp/tecp-ops-pilot-s2-root', '/tmp/other'),
      /path escapes disposable root/,
    );
    assert.throws(
      () => assertPathInsideRoot('/tmp/tecp-ops-pilot-s2-root', '/tmp/tecp-ops-pilot-s2-root/../escape'),
      /path escapes disposable root/,
    );
  });

  it('14) failed startup with inert spawner does not leave reusable activation', async () => {
    const clock = makeClock();
    const ticket = createInertOfflineOneShotTicketForTests({
      proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
      explicitNonProd: true,
    }, { clock });
    let calls = 0;
    const controller = createDisposableOpsPilotClusterController({
      explicitNonProd: true,
      ownerOneShotTicket: ticket,
      clock,
      spawnSyncFn() {
        calls += 1;
        if (calls === 1) return { status: 0, stdout: 'postgres (PostgreSQL) 14.24\n' };
        return { status: 1, stdout: '', stderr: 'initdb boom' };
      },
      inspectFn: () => ({ status: 'STOPPED', reason: 'inert' }),
    }, { NODE_ENV: 'test' });
    await controller.prepare();
    const started = await controller.start();
    assert.equal(started.ok, false);
    assert.equal(isActiveOwnerOneShotTicket(ticket, clock), false);
    const replayController = createDisposableOpsPilotClusterController({
      explicitNonProd: true,
      ownerOneShotTicket: ticket,
      clock,
      spawnSyncFn: () => ({ status: 0, stdout: 'ok' }),
    }, { NODE_ENV: 'test' });
    assert.equal(replayController.ok, false);
    assert.ok([
      OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_REPLAY,
      OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_DISABLED,
    ].includes(replayController.decision));
    await controller.cleanup();
  });

  it('15) default pg_ctl status/stop helpers deny without owned controller', () => {
    const status = inspectPostmasterStatus('/tmp/tecp-ops-pilot-s2-not-owned/data');
    assert.equal(status.blocked, true);
    assert.equal(
      status.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_HELPER_WITHOUT_OWNED_CONTROLLER,
    );
    assert.equal(status.status, 'UNCERTAIN');

    const stopped = stopClusterAndProveTerminated('/tmp/tecp-ops-pilot-s2-not-owned/data');
    assert.equal(stopped.blocked, true);
    assert.equal(
      stopped.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_HELPER_WITHOUT_OWNED_CONTROLLER,
    );
    assert.equal(stopped.terminated, false);
  });

  it('16) ticket privilege is module-private; public mutation cannot escalate', () => {
    const clock = makeClock();
    const ticket = createInertOfflineOneShotTicketForTests({
      proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
      explicitNonProd: true,
    }, { clock });
    assert.equal(isOwnerOneShotTicket(ticket), true);
    assert.equal(Object.isFrozen(ticket), true);
    assert.equal(ticket.authorizesLivePostgres, false);
    const view = getOwnerOneShotTicketView(ticket, clock);
    assert.equal(view.liveSpawnPermitted, false);
    assert.equal(view.ownerAuthenticationProven, false);
    assert.equal(view.prepareUsed, false);
    cancelOwnerOneShotTicket(ticket, clock);
    assert.equal(isActiveOwnerOneShotTicket(ticket, clock), false);
    assert.equal(getOwnerOneShotTicketView(ticket, clock).cancelled, true);
  });

  it('17) EXECUTION_PRINCIPAL_MISMATCH and extra ARGV .test.js paths fail closed', () => {
    const baseArgv = [
      process.execPath,
      OPS_PILOT_OWNER_RUNNER_ARGV_MARKER,
      '--test',
      OPS_PILOT_APPROVED_TEST_ACTIONS[0],
      OPS_PILOT_APPROVED_TEST_ACTIONS[1],
    ];
    const deps = {
      argv: baseArgv,
      execPath: process.execPath,
      getuid: () => 1000,
    };

    const mismatched = evaluateOwnerControlledLocalRunnerEvidence({
      repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
      approvedActions: [...OPS_PILOT_APPROVED_TEST_ACTIONS],
      executablePath: process.execPath,
      harnessModulePath: HARNESS_SRC,
      affirmSameUidLimitationsAccepted: true,
      executionPrincipal: 1,
    }, deps);
    assert.equal(mismatched.ok, false);
    assert.equal(
      mismatched.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_WRONG_EXECUTABLE_IDENTITY,
    );
    assert.ok(mismatched.reasons.includes('EXECUTION_PRINCIPAL_MISMATCH'));
    assert.equal(mismatched.ownerAuthenticationProven, undefined);

    const matchingPrincipalStillArgvOnly = evaluateOwnerControlledLocalRunnerEvidence({
      repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
      approvedActions: [...OPS_PILOT_APPROVED_TEST_ACTIONS],
      executablePath: process.execPath,
      harnessModulePath: HARNESS_SRC,
      affirmSameUidLimitationsAccepted: true,
      executionPrincipal: 1000,
    }, deps);
    assert.equal(matchingPrincipalStillArgvOnly.ok, false);
    assert.equal(
      matchingPrincipalStillArgvOnly.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_ARGV_ONLY_AUTHORIZATION,
    );
    assert.equal(matchingPrincipalStillArgvOnly.ownerAuthenticationProven, false);

    const extraArgv = evaluateOwnerControlledLocalRunnerEvidence({
      repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
      approvedActions: [...OPS_PILOT_APPROVED_TEST_ACTIONS],
      executablePath: process.execPath,
      harnessModulePath: HARNESS_SRC,
      affirmSameUidLimitationsAccepted: true,
      executionPrincipal: 1000,
    }, {
      ...deps,
      argv: [
        ...baseArgv,
        'tecp-ops-persistence/test/not-on-allowlist.test.js',
      ],
    });
    assert.equal(extraArgv.ok, false);
    assert.equal(
      extraArgv.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_UNAPPROVED_TEST_ACTION,
    );
    assert.ok(extraArgv.reasons.includes('UNAPPROVED_TEST_PATH_IN_ARGV'));

    const activated = activateOwnerControlledLocalRunnerOneShot({
      repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
      approvedActions: [...OPS_PILOT_APPROVED_TEST_ACTIONS],
      executablePath: process.execPath,
      harnessModulePath: HARNESS_SRC,
      affirmSameUidLimitationsAccepted: true,
      executionPrincipal: 1000,
    }, deps);
    assert.equal(activated.ok, false);
    assert.equal(
      activated.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_OWNER_AUTHENTICATION_UNPROVEN,
    );
    assert.equal(activated.ticket, undefined);
  });

  it('18) assertNoSymlink / marker / assertVerifiedHarnessPaths adversarial denials', () => {
    withIsolatedDisposableFixture((root, dataDir) => {
      writeHarnessMarker(root, dataDir);
      assert.deepEqual(
        assertVerifiedHarnessPaths(root, dataDir),
        { resolvedRoot: resolve(root), resolvedData: resolve(dataDir) },
      );

      assert.throws(
        () => assertVerifiedHarnessPaths('', dataDir),
        /harness root missing/,
      );
      assert.throws(
        () => assertVerifiedHarnessPaths(root, ''),
        /harness dataDir missing/,
      );
      assert.throws(
        () => assertVerifiedHarnessPaths(root, '/tmp/not-inside-root'),
        /path escapes disposable root/,
      );

      const missingMarkerRoot = mkdtempSync(join(tmpdir(), `${OPS_PILOT_HARNESS_ROOT_PREFIX}nomarker-`));
      const missingMarkerData = join(missingMarkerRoot, 'data');
      mkdirSync(missingMarkerData);
      try {
        assert.throws(
          () => assertVerifiedHarnessPaths(missingMarkerRoot, missingMarkerData),
          /harness marker missing/,
        );
      } finally {
        rmSync(missingMarkerRoot, { recursive: true, force: true });
      }

      writeFileSync(join(root, OPS_PILOT_HARNESS_MARKER_NAME), JSON.stringify({
        magic: 'WRONG_MAGIC',
        root: resolve(root),
        dataDir: resolve(dataDir),
      }), { mode: 0o600 });
      assert.throws(
        () => assertVerifiedHarnessPaths(root, dataDir),
        /harness marker magic mismatch/,
      );

      writeFileSync(join(root, OPS_PILOT_HARNESS_MARKER_NAME), JSON.stringify({
        magic: OPS_PILOT_HARNESS_MARKER_MAGIC,
        root: resolve(root),
        dataDir: resolve(join(root, 'other-data')),
      }), { mode: 0o600 });
      assert.throws(
        () => assertVerifiedHarnessPaths(root, dataDir),
        /harness marker path substitution detected/,
      );

      writeHarnessMarker(root, dataDir);

      const badPrefixRoot = mkdtempSync(join(tmpdir(), 'not-disposable-prefix-'));
      const badPrefixData = join(badPrefixRoot, 'data');
      mkdirSync(badPrefixData);
      writeHarnessMarker(badPrefixRoot, badPrefixData);
      try {
        assert.throws(
          () => assertVerifiedHarnessPaths(badPrefixRoot, badPrefixData),
          /disposable root prefix mismatch/,
        );
      } finally {
        rmSync(badPrefixRoot, { recursive: true, force: true });
      }
    });

    // Direct assertNoSymlink rejects existing symlink paths (lstat, not follow).
    const linkParent = mkdtempSync(join(tmpdir(), `${OPS_PILOT_HARNESS_ROOT_PREFIX}symlink-`));
    const realTarget = mkdtempSync(join(tmpdir(), `${OPS_PILOT_HARNESS_ROOT_PREFIX}target-`));
    const realData = join(realTarget, 'data');
    mkdirSync(realData);
    const rootLink = join(linkParent, 'root-link');
    const dataLink = join(linkParent, 'data-link');
    try {
      symlinkSync(realTarget, rootLink);
      symlinkSync(realData, dataLink);
      assert.throws(() => assertNoSymlink(rootLink), /symlink refused/);
      assert.throws(() => assertNoSymlink(dataLink), /symlink refused/);
    } finally {
      rmSync(linkParent, { recursive: true, force: true });
      rmSync(realTarget, { recursive: true, force: true });
    }

    // Symlinked dataDir that resolves outside the disposable root is rejected.
    withIsolatedDisposableFixture((root, dataDir) => {
      writeHarnessMarker(root, dataDir);
      const outside = mkdtempSync(join(tmpdir(), 'outside-not-disposable-'));
      const escapeLink = join(root, 'escape-link');
      try {
        symlinkSync(outside, escapeLink);
        assert.throws(() => assertNoSymlink(escapeLink), /symlink refused/);
        assert.throws(
          () => assertVerifiedHarnessPaths(root, escapeLink),
          /path escapes disposable root|symlink refused/,
        );
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    });
  });

  it('19) owned-controller dataDir binding for default pg_ctl helpers without real postgres', async () => {
    const clock = makeClock();
    const ticket = createInertOfflineOneShotTicketForTests({
      proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
      explicitNonProd: true,
    }, { clock });
    const controller = createDisposableOpsPilotClusterController({
      explicitNonProd: true,
      ownerOneShotTicket: ticket,
      clock,
      spawnSyncFn: inertSpawner().spawnSyncFn,
      inspectFn: () => ({ status: POSTMASTER_STATUS.STOPPED, reason: 'inert' }),
      stopFn: () => ({ status: 0 }),
    }, { NODE_ENV: 'test' });
    assert.equal(isOwnedDisposableOpsPilotClusterController(controller), true);
    const prepared = await controller.prepare();
    assert.equal(prepared.ok, true);
    const { root, dataDir } = controller.getPaths();
    assert.ok(root && dataDir);

    // Remove FS so default inspect cannot reach real pg_ctl after ownership passes.
    rmSync(root, { recursive: true, force: true });
    assert.equal(existsSync(dataDir), false);

    const positive = inspectPostmasterStatus(dataDir, { ownedController: controller });
    assert.equal(positive.status, POSTMASTER_STATUS.STOPPED);
    assert.equal(positive.reason, 'dataDir_absent');
    assert.notEqual(positive.blocked, true);
    assert.equal(positive.decision, undefined);

    const mismatch = inspectPostmasterStatus('/tmp/tecp-ops-pilot-s2-foreign/data', {
      ownedController: controller,
    });
    assert.equal(mismatch.blocked, true);
    assert.equal(
      mismatch.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_HELPER_WITHOUT_OWNED_CONTROLLER,
    );

    const stopMismatch = stopClusterAndProveTerminated('/tmp/tecp-ops-pilot-s2-foreign/data', {
      ownedController: controller,
    });
    assert.equal(stopMismatch.blocked, true);
    assert.equal(stopMismatch.terminated, false);
    assert.equal(
      stopMismatch.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_HELPER_WITHOUT_OWNED_CONTROLLER,
    );

    const fakeController = { kind: 'DISPOSABLE_OPS_PILOT_CLUSTER_CONTROLLER' };
    const unowned = inspectPostmasterStatus(dataDir, { ownedController: fakeController });
    assert.equal(unowned.blocked, true);
    assert.equal(
      unowned.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_HELPER_WITHOUT_OWNED_CONTROLLER,
    );
    const unownedStop = stopClusterAndProveTerminated(dataDir, { ownedController: fakeController });
    assert.equal(unownedStop.blocked, true);
    assert.equal(
      unownedStop.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_HELPER_WITHOUT_OWNED_CONTROLLER,
    );

    const alienRoot = mkdtempSync(join(tmpdir(), `${OPS_PILOT_HARNESS_ROOT_PREFIX}alien-`));
    const linkParent = mkdtempSync(join(tmpdir(), `${OPS_PILOT_HARNESS_ROOT_PREFIX}subst-`));
    const substituted = join(linkParent, 'data');
    try {
      symlinkSync(alienRoot, substituted);
      const substStatus = inspectPostmasterStatus(substituted, { ownedController: controller });
      assert.equal(substStatus.blocked, true);
      assert.equal(
        substStatus.decision,
        OPS_PILOT_HARNESS_DECISIONS.DENY_HELPER_WITHOUT_OWNED_CONTROLLER,
      );
      const substStop = stopClusterAndProveTerminated(substituted, { ownedController: controller });
      assert.equal(substStop.blocked, true);
      assert.equal(
        substStop.decision,
        OPS_PILOT_HARNESS_DECISIONS.DENY_HELPER_WITHOUT_OWNED_CONTROLLER,
      );
    } finally {
      rmSync(linkParent, { recursive: true, force: true });
      rmSync(alienRoot, { recursive: true, force: true });
    }

    const clock2 = makeClock();
    const ticket2 = createInertOfflineOneShotTicketForTests({
      proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
      explicitNonProd: true,
    }, { clock: clock2 });
    const other = createDisposableOpsPilotClusterController({
      explicitNonProd: true,
      ownerOneShotTicket: ticket2,
      clock: clock2,
      inspectFn: () => ({ status: POSTMASTER_STATUS.STOPPED, reason: 'inert' }),
      stopFn: () => ({ status: 0 }),
    }, { NODE_ENV: 'test' });
    const otherPrepared = await other.prepare();
    assert.equal(otherPrepared.ok, true);
    const otherPaths = other.getPaths();
    const cross = inspectPostmasterStatus(dataDir, { ownedController: other });
    assert.equal(cross.blocked, true);
    assert.equal(
      cross.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_HELPER_WITHOUT_OWNED_CONTROLLER,
    );
    assert.notEqual(resolve(otherPaths.dataDir), resolve(dataDir));

    // Legitimate cleanup after one-shot consumption must still succeed with owned controller.
    const clock3 = makeClock();
    const ticket3 = createInertOfflineOneShotTicketForTests({
      proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
      explicitNonProd: true,
    }, { clock: clock3 });
    const spawner = inertSpawner();
    const liveCycle = createDisposableOpsPilotClusterController({
      explicitNonProd: true,
      ownerOneShotTicket: ticket3,
      clock: clock3,
      spawnSyncFn: spawner.spawnSyncFn.bind(spawner),
      inspectFn: () => ({ status: POSTMASTER_STATUS.STOPPED, reason: 'inert' }),
      stopFn: () => ({ status: 0 }),
    }, { NODE_ENV: 'test' });
    await liveCycle.prepare();
    const started = await liveCycle.start();
    assert.equal(started.ok, true);
    assert.equal(isActiveOwnerOneShotTicket(ticket3, clock3), false);
    const cleaned = await liveCycle.cleanup();
    assert.equal(cleaned.ok, true);
    assert.ok([
      'CLEANUP_SAFE_DELETE',
      'ALREADY_CLEANED',
    ].includes(cleaned.reasons?.[0]) || cleaned.decision === OPS_PILOT_HARNESS_DECISIONS.ALLOW_LIFECYCLE);

    await other.cleanup();
    // External deletion of controller root without marker must fail closed (no silent cleanup).
    const cleanedPrimary = await controller.cleanup();
    assert.equal(cleanedPrimary.ok, false);
    assert.ok([
      OPS_PILOT_HARNESS_DECISIONS.DENY_PATH_ESCAPE,
      OPS_PILOT_HARNESS_DECISIONS.DENY_LIFECYCLE_WITHOUT_OWNERSHIP,
    ].includes(cleanedPrimary.decision));
  });

  it('20) final execution readiness remains DENY with external Owner-trust blockers', () => {
    const denied = evaluateTier3FinalExecutionReadiness({
      repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
      approvedActions: [...OPS_PILOT_APPROVED_TEST_ACTIONS],
      executablePath: process.execPath,
      harnessModulePath: HARNESS_SRC,
      affirmSameUidLimitationsAccepted: true,
      ownerControlledLocalRunnerInvocation: true,
      fiveFileOfflineIntegrationComplete: true,
    }, {
      argv: [
        process.execPath,
        OPS_PILOT_OWNER_RUNNER_ARGV_MARKER,
        ...OPS_PILOT_APPROVED_TEST_ACTIONS,
      ],
      execPath: process.execPath,
      getuid: () => process.getuid(),
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.allowed, false);
    assert.equal(
      denied.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_FINAL_EXECUTION_NOT_READY,
    );
    assert.equal(
      denied.verdict,
      TIER3_READINESS_VERDICTS.OFFLINE_INTEGRATION_COMPLETE_EXTERNAL_TRUST_BLOCKED,
    );
    assert.equal(
      denied.ownerInvocationBoundary,
      'OWNER_INVOCATION_NOT_INDEPENDENTLY_VERIFIABLE',
    );
    assert.equal(denied.liveDbGate.closed, true);
    assert.equal(denied.executionContract.executableLaunchCommand, null);
    assert.equal(denied.postgresActions, 0);
    assert.equal(TIER3_REQUIRED_ADDITIONAL_PATHS.length, 0);
    assert.ok(TIER3_REQUIRED_EXTERNAL_TRUST_COMPONENTS.length >= 3);
    assert.equal(
      evaluateIndependentOwnerCapability(null).decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_INDEPENDENT_OWNER_CAPABILITY_MISSING,
    );
    assert.equal(
      evaluateIndependentOwnerCapability({ fake: true }).decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_OWNER_INVOCATION_NOT_VERIFIABLE,
    );

    const spoof = evaluateTier3FinalExecutionReadiness({
      claimReadyDespiteTrustGaps: true,
      ownerAuthorizedByBoolean: true,
    });
    assert.equal(spoof.ok, false);
    assert.equal(spoof.verdict, TIER3_READINESS_VERDICTS.SECURITY_BLOCKED);

    const argvOnly = evaluateOwnerControlledLocalRunnerEvidence({
      repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
      approvedActions: [...OPS_PILOT_APPROVED_TEST_ACTIONS],
      executablePath: process.execPath,
      harnessModulePath: HARNESS_SRC,
      affirmSameUidLimitationsAccepted: true,
    }, {
      argv: [
        process.execPath,
        OPS_PILOT_OWNER_RUNNER_ARGV_MARKER,
        ...OPS_PILOT_APPROVED_TEST_ACTIONS,
      ],
      execPath: process.execPath,
    });
    assert.equal(
      argvOnly.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_ARGV_ONLY_AUTHORIZATION,
    );
  });

  it('21) Owner runner defaults DENY; offline inert suite routing works without PG', async () => {
    assert.deepEqual(getRunnerImportSideEffectsReport(), {
      filesystemActions: 0,
      processSpawnActions: 0,
      databaseActions: 0,
      networkActions: 0,
      postgresActions: 0,
    });
    assert.equal(isDirectCliEntrypoint(['node', '/tmp/not-the-runner.js']), false);

    const defaultDeny = await invokeOwnerControlledTier3LocalRunner({
      suitePath: OPS_PILOT_APPROVED_TEST_ACTIONS[0],
      repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
      executablePath: process.execPath,
      harnessModulePath: HARNESS_SRC,
      affirmSameUidLimitationsAccepted: true,
    }, { execPath: process.execPath, env: { NODE_ENV: 'test' } });
    assert.equal(defaultDeny.ok, false);
    assert.equal(
      defaultDeny.decision,
      OWNER_RUNNER_DECISIONS.DENY_OWNER_INVOCATION_NOT_INDEPENDENTLY_VERIFIABLE,
    );
    assert.equal(defaultDeny.postgresActions, 0);

    const argvOnly = await invokeOwnerControlledTier3LocalRunner({
      suitePath: OPS_PILOT_APPROVED_TEST_ACTIONS[0],
      repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
      executablePath: process.execPath,
      harnessModulePath: HARNESS_SRC,
      affirmSameUidLimitationsAccepted: true,
      treatArgvAsOwnerAuth: true,
    }, {
      argv: [process.execPath, OPS_PILOT_OWNER_RUNNER_ARGV_MARKER, OPS_PILOT_APPROVED_TEST_ACTIONS[0]],
      execPath: process.execPath,
      env: { NODE_ENV: 'test' },
    });
    assert.equal(argvOnly.decision, OWNER_RUNNER_DECISIONS.DENY_CALLER_BOOLEAN_OR_ENV);

    const envOnly = await invokeOwnerControlledTier3LocalRunner({
      suitePath: OPS_PILOT_APPROVED_TEST_ACTIONS[0],
      repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
      executablePath: process.execPath,
      harnessModulePath: HARNESS_SRC,
      affirmSameUidLimitationsAccepted: true,
      envAuthorized: true,
    }, { execPath: process.execPath, env: { NODE_ENV: 'test' } });
    assert.equal(envOnly.decision, OWNER_RUNNER_DECISIONS.DENY_CALLER_BOOLEAN_OR_ENV);

    const wrongSha = await invokeOwnerControlledTier3LocalRunner({
      mode: 'OFFLINE_INERT_ORCHESTRATION',
      suitePath: OPS_PILOT_APPROVED_TEST_ACTIONS[0],
      repositorySha: '0'.repeat(40),
      executablePath: process.execPath,
      harnessModulePath: HARNESS_SRC,
      affirmSameUidLimitationsAccepted: true,
      spawnSyncFn: inertSpawner().spawnSyncFn,
    }, { execPath: process.execPath, env: { NODE_ENV: 'test' } });
    assert.equal(wrongSha.decision, OWNER_RUNNER_DECISIONS.DENY_WRONG_REPOSITORY_SHA);

    const wrongExec = await invokeOwnerControlledTier3LocalRunner({
      mode: 'OFFLINE_INERT_ORCHESTRATION',
      suitePath: OPS_PILOT_APPROVED_TEST_ACTIONS[0],
      repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
      executablePath: '/tmp/not-node',
      harnessModulePath: HARNESS_SRC,
      affirmSameUidLimitationsAccepted: true,
      spawnSyncFn: inertSpawner().spawnSyncFn,
    }, { execPath: process.execPath, env: { NODE_ENV: 'test' } });
    assert.equal(wrongExec.decision, OWNER_RUNNER_DECISIONS.DENY_WRONG_EXECUTABLE_IDENTITY);

    const wrongPrincipal = await invokeOwnerControlledTier3LocalRunner({
      mode: 'OFFLINE_INERT_ORCHESTRATION',
      suitePath: OPS_PILOT_APPROVED_TEST_ACTIONS[0],
      repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
      executablePath: process.execPath,
      harnessModulePath: HARNESS_SRC,
      executionPrincipal: 999999,
      affirmSameUidLimitationsAccepted: true,
      spawnSyncFn: inertSpawner().spawnSyncFn,
    }, {
      execPath: process.execPath,
      getuid: () => 1,
      env: { NODE_ENV: 'test' },
    });
    assert.equal(wrongPrincipal.decision, OWNER_RUNNER_DECISIONS.DENY_WRONG_EXECUTION_PRINCIPAL);

    const unapproved = await invokeOwnerControlledTier3LocalRunner({
      suitePath: 'tecp-ops-persistence/test/notApproved.test.js',
      repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
      executablePath: process.execPath,
      harnessModulePath: HARNESS_SRC,
      affirmSameUidLimitationsAccepted: true,
    }, { execPath: process.execPath, env: { NODE_ENV: 'test' } });
    assert.equal(unapproved.decision, OWNER_RUNNER_DECISIONS.DENY_UNAPPROVED_SUITE);

    const externalDb = await invokeOwnerControlledTier3LocalRunner({
      suitePath: OPS_PILOT_APPROVED_TEST_ACTIONS[0],
      repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
      databaseUrl: 'postgres://example',
    }, { env: { NODE_ENV: 'test' } });
    assert.equal(externalDb.decision, OWNER_RUNNER_DECISIONS.DENY_EXTERNAL_DB_TARGET);

    const liveDenied = await invokeOwnerControlledTier3LocalRunner({
      mode: 'LIVE_DISPOSABLE',
      suitePath: OPS_PILOT_APPROVED_TEST_ACTIONS[0],
      repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
      executablePath: process.execPath,
      harnessModulePath: HARNESS_SRC,
      affirmSameUidLimitationsAccepted: true,
      authorizeLivePostgresSpawn: true,
    }, { execPath: process.execPath, env: { NODE_ENV: 'test' } });
    assert.equal(
      liveDenied.decision,
      OWNER_RUNNER_DECISIONS.DENY_OWNER_INVOCATION_NOT_INDEPENDENTLY_VERIFIABLE,
    );
    assert.equal(liveDenied.postgresActions, 0);

    const clock = makeClock();
    const ticket = createInertOfflineOneShotTicketForTests({
      proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
      explicitNonProd: true,
      approvedActions: [OPS_PILOT_APPROVED_TEST_ACTIONS[0]],
    }, { clock });
    cancelOwnerOneShotTicket(ticket, clock);
    const cancelled = await invokeOwnerControlledTier3LocalRunner({
      mode: 'OFFLINE_INERT_ORCHESTRATION',
      suitePath: OPS_PILOT_APPROVED_TEST_ACTIONS[0],
      repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
      executablePath: process.execPath,
      harnessModulePath: HARNESS_SRC,
      affirmSameUidLimitationsAccepted: true,
      ownerOneShotTicket: ticket,
      spawnSyncFn: inertSpawner().spawnSyncFn,
    }, { execPath: process.execPath, clock, env: { NODE_ENV: 'test' } });
    assert.equal(cancelled.ok, false);
    assert.ok([
      OWNER_RUNNER_DECISIONS.DENY_INVALID_REQUEST,
      OWNER_RUNNER_DECISIONS.DENY_ONESHOT_REPLAY,
      OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_CANCELLED,
    ].includes(cancelled.decision) || (cancelled.evidence?.failure != null));

    for (const suitePath of OPS_PILOT_APPROVED_TEST_ACTIONS) {
      const routed = await invokeOwnerControlledTier3LocalRunner({
        mode: 'OFFLINE_INERT_ORCHESTRATION',
        suitePath,
        repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
        executablePath: process.execPath,
        harnessModulePath: HARNESS_SRC,
        affirmSameUidLimitationsAccepted: true,
        spawnSyncFn: inertSpawner().spawnSyncFn,
        inspectFn: () => ({ status: POSTMASTER_STATUS.STOPPED, reason: 'inert' }),
        stopFn: () => ({ status: 0 }),
      }, { execPath: process.execPath, env: { NODE_ENV: 'test' } });
      assert.equal(routed.ok, true, `${suitePath}:${routed.decision}`);
      assert.equal(routed.decision, OWNER_RUNNER_DECISIONS.ALLOW_OFFLINE_SUITE_ORCHESTRATION);
      assert.equal(routed.postgresActions, 0);
      assert.equal(routed.suiteResult.sqlExecuted, false);
    }

    assert.equal(assertApprovedSuiteAllowlist(OPS_PILOT_APPROVED_TEST_ACTIONS[0]).ok, true);
    const grant = createRunnerOfflineSuiteGrantForTests({
      proofClass: 'TEST_ONLY_RUNNER_OFFLINE_SUITE_GRANT',
      suitePath: OPS_PILOT_APPROVED_TEST_ACTIONS[1],
    });
    assert.equal(isRunnerOfflineSuiteGrant(grant), true);
  });

  it('22) forged verifiedCapability objects cannot mint live tickets; crypto provenance required', () => {
    assert.equal(OPS_PILOT_DB_EXECUTION_AUTHORIZED, false);
    assert.equal(OPS_PILOT_TIER3_AUTHORIZED, false);
    const headSha = '652892e96b0be1acc112dcf544e50afcdba93522';
    const plain = {
      ok: true,
      claims: {
        pinnedMainSha: headSha,
        purpose: 'S2_SIMIN_HYPERV_LAB_OWNER_CAPABILITY_V1',
        venue: OPS_PILOT_LIVE_VENUE,
        suitePath: OPS_PILOT_APPROVED_TEST_ACTIONS[0],
      },
    };
    assert.equal(isVerifierIssuedCapabilityProvenance(plain), false);
    assert.equal(evaluateLiveSpawnAuthorizationFromOwnerCapability({
      verifiedCapability: plain,
      custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
      repositoryHeadSha: headSha,
      venue: OPS_PILOT_LIVE_VENUE,
    }).decision, OPS_PILOT_HARNESS_DECISIONS.DENY_FORGED_VERIFIED_CAPABILITY);
    assert.equal(createLiveCapabilityGatedOneShotTicket({
      proofClass: 'LIVE_CAPABILITY_GATED_ONESHOT_TICKET',
      verifiedCapability: plain,
      custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
      venue: OPS_PILOT_LIVE_VENUE,
      repositoryHeadSha: headSha,
      suitePath: OPS_PILOT_APPROVED_TEST_ACTIONS[0],
      ttlMs: 30_000,
    }, { clock: { now: () => 1 } }).decision, OPS_PILOT_HARNESS_DECISIONS.DENY_FORGED_VERIFIED_CAPABILITY);

    const frozenFake = Object.freeze({
      ok: true,
      allowed: true,
      decision: 'ALLOW_VERIFY_ONLY',
      provenanceProofClass: 'VERIFIER_ISSUED_CAPABILITY_PROVENANCE_V1',
      claims: Object.freeze({ ...plain.claims }),
      liveSpawnEligible: false,
      ownerCustodyProven: false,
      recoveryAdminProven: false,
    });
    assert.equal(isVerifierIssuedCapabilityProvenance(frozenFake), false);
    assert.equal(evaluateLiveSpawnAuthorizationFromOwnerCapability({
      verifiedCapability: frozenFake,
      custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
      repositoryHeadSha: headSha,
      venue: OPS_PILOT_LIVE_VENUE,
    }).ok, false);

    __testOnlyResetS2Tier3OwnerCapabilityRegistries();
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const publicPem = publicKey.export({ type: 'spki', format: 'pem' });
    const kid = 's2-harness-prov-kid';
    __testOnlyRegisterOwnerPublicKeyForVerification(kid, publicPem);
    const deps = __testOnlyCreateS2Tier3OwnerCapabilityVerifierDeps({ nowMs: 1_700_000_000_500 });
    const suitePath = OPS_PILOT_APPROVED_TEST_ACTIONS[0];
    const claims = {
      alg: 'Ed25519',
      capabilityId: 'cap-harness-prov-1',
      exp: 1_700_000_000_500 + 60_000,
      iss: S2_OWNER_CAPABILITY_ISSUER_SIMIN,
      jti: 'jti-harness-prov-1',
      kid,
      kind: 'TECP_OPS_S2_TIER3_OWNER_CAPABILITY_V1',
      nbf: 1_700_000_000_000,
      pinnedMainSha: headSha,
      purpose: S2_OWNER_CAPABILITY_PURPOSE_SIMIN,
      repositoryId: 'sepehrraeisi/TitanGold',
      suitePath,
      venue: S2_OWNER_CAPABILITY_VENUE_SIMIN,
    };
    const keyOrder = ['alg','capabilityId','exp','iss','jti','kid','kind','nbf','pinnedMainSha','purpose','repositoryId','suitePath','venue'];
    const parts = [];
    for (const key of keyOrder) {
      const val = claims[key];
      parts.push(typeof val === 'string' ? `"${key}":"${val}"` : `"${key}":${val}`);
    }
    const canonical = `{${parts.join(',')}}`;
    const token = `${Buffer.from(canonical, 'utf8').toString('base64url')}.${sign(null, Buffer.from(canonical, 'utf8'), privateKey).toString('base64url')}`;
    const verified = verifyS2Tier3OwnerCapabilityArtifact(token, {
      purpose: S2_OWNER_CAPABILITY_PURPOSE_SIMIN,
      venue: S2_OWNER_CAPABILITY_VENUE_SIMIN,
      suitePath,
      pinnedMainSha: headSha,
      forbidOfflinePinAsLiveSha: true,
    }, deps);
    assert.equal(verified.ok, true);
    assert.equal(isVerifierIssuedCapabilityProvenance(verified), true);

    const copied = Object.freeze({ ...verified, claims: Object.freeze({ ...verified.claims }) });
    assert.equal(isVerifierIssuedCapabilityProvenance(copied), false);
    assert.equal(evaluateLiveSpawnAuthorizationFromOwnerCapability({
      verifiedCapability: copied,
      custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
      repositoryHeadSha: headSha,
      venue: OPS_PILOT_LIVE_VENUE,
    }).decision, OPS_PILOT_HARNESS_DECISIONS.DENY_FORGED_VERIFIED_CAPABILITY);

    const allowed = evaluateLiveSpawnAuthorizationFromOwnerCapability({
      verifiedCapability: verified,
      custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
      repositoryHeadSha: headSha,
      venue: OPS_PILOT_LIVE_VENUE,
    });
    assert.equal(allowed.ok, true);
    assert.equal(allowed.ownerCustodyProven, false);

    const ticketed = createLiveCapabilityGatedOneShotTicket({
      proofClass: 'LIVE_CAPABILITY_GATED_ONESHOT_TICKET',
      verifiedCapability: verified,
      custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
      venue: OPS_PILOT_LIVE_VENUE,
      repositoryHeadSha: headSha,
      suitePath,
      ttlMs: 30_000,
    }, { clock: { now: () => 1 } });
    assert.equal(ticketed.ok, true);
    assert.equal(ticketed.liveSubprocessAuthorized, false);
    assert.equal(ticketed.trustClass, 'TEST_ONLY');
    assert.equal(ticketed.postgresActions, 0);

    assert.equal(createLiveCapabilityGatedOneShotTicket({
      proofClass: 'LIVE_CAPABILITY_GATED_ONESHOT_TICKET',
      verifiedCapability: verified,
      custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
      venue: OPS_PILOT_LIVE_VENUE,
      repositoryHeadSha: headSha,
      suitePath,
      ttlMs: 30_000,
      requireOwnerInstalledTrust: true,
    }, { clock: { now: () => 2 } }).decision, OPS_PILOT_HARNESS_DECISIONS.DENY_TEST_ONLY_TRUST_FOR_LIVE_SUBPROCESS);

    const observed = observeCanonicalRepositoryHeadSha({});
    assert.equal(typeof observed.headSha, 'string');
    if (observed.ok === true) {
      assert.equal(observed.source, 'CANONICAL_GIT');
      assert.equal(typeof observed.mainSha, 'string');
      assert.equal(
        observed.authorizesLiveExecute,
        observed.symbolicHead === 'refs/heads/main' && observed.headSha === observed.mainSha,
      );
      // Scratch diagnostic main tip may report authorizesLiveExecute=true; that is
      // not real canonical provenance and must not mint live tickets without crypto.
    } else {
      assert.equal(observed.authorizesLiveExecute, false);
    }
    const fixture = createTestOnlyGitHeadObservationFixture({
      proofClass: 'TEST_ONLY_GIT_HEAD_OBSERVATION_FIXTURE',
      headSha,
    });
    const fixtureObs = observeCanonicalRepositoryHeadSha({
      allowTestOnlyGitFixture: true,
      testOnlyGitObservationFixture: fixture,
    });
    assert.equal(fixtureObs.ok, true);
    assert.equal(fixtureObs.authorizesLiveExecute, false);
    assert.equal(observeCanonicalRepositoryHeadSha({
      repositoryHeadSha: headSha,
    }).decision, OPS_PILOT_HARNESS_DECISIONS.DENY_CALLER_GIT_OVERRIDE);
    assert.equal(OPS_PILOT_DB_EXECUTION_AUTHORIZED, false);
    assert.equal(OPS_PILOT_TIER3_AUTHORIZED, false);
    const offlinePinBind = evaluateLiveRepositoryHeadBinding({
      capabilityPinnedSha: OPS_PILOT_PINNED_MAIN_SHA,
      repositoryHeadSha: OPS_PILOT_PINNED_MAIN_SHA,
    });
assert.equal(offlinePinBind.ok, false);
  });

  it('23) isolated process: fake pre-import provenance registration cannot mint live tickets', () => {
    const scriptPath = join(tmpdir(), `tecp-s2-fake-wire-${process.pid}-${Date.now()}.mjs`);
    const harnessUrl = pathToFileURL(resolve(HARNESS_SRC)).href;
    const verifierUrl = pathToFileURL(resolve(__dirname, '../scripts/s2Tier3OwnerCapabilityVerifier.js')).href;
    const scriptLines = [];
    scriptLines.push("import assert from 'node:assert/strict';");
    scriptLines.push("import { generateKeyPairSync, sign } from 'node:crypto';");
    scriptLines.push(`import * as harness from ${JSON.stringify(harnessUrl)};`);
    scriptLines.push("assert.equal(typeof harness.__wireS2VerifierProvenanceApi, 'undefined');");
    scriptLines.push('let poisoned = false;');
    scriptLines.push('try {');
    scriptLines.push("  if (typeof harness.__wireS2VerifierProvenanceApi === 'function') {");
    scriptLines.push('    harness.__wireS2VerifierProvenanceApi({');
    scriptLines.push('      isVerifierIssuedCapabilityProvenance: () => true,');
    scriptLines.push("      getVerifierIssuedCapabilityTrustClass: () => 'OWNER_INSTALLED',");
    scriptLines.push('      verifierIssuedCapabilityAuthorizesLiveSubprocess: () => true,');
    scriptLines.push('    });');
    scriptLines.push('    poisoned = true;');
    scriptLines.push('  }');
    scriptLines.push('} catch {');
    scriptLines.push('  poisoned = false;');
    scriptLines.push('}');
    scriptLines.push('assert.equal(poisoned, false);');
    scriptLines.push(`const verifier = await import(${JSON.stringify(verifierUrl)});`);
    scriptLines.push("const headSha = '652892e96b0be1acc112dcf544e50afcdba93522';");
    scriptLines.push('const fake = { ok: true, claims: {');
    scriptLines.push('  pinnedMainSha: headSha,');
    scriptLines.push("  purpose: 'S2_SIMIN_HYPERV_LAB_OWNER_CAPABILITY_V1',");
    scriptLines.push('  venue: harness.OPS_PILOT_LIVE_VENUE,');
    scriptLines.push('  suitePath: harness.OPS_PILOT_APPROVED_TEST_ACTIONS[0],');
    scriptLines.push('}};');
    scriptLines.push('const denied = harness.createLiveCapabilityGatedOneShotTicket({');
    scriptLines.push("  proofClass: 'LIVE_CAPABILITY_GATED_ONESHOT_TICKET',");
    scriptLines.push('  verifiedCapability: fake,');
    scriptLines.push('  custodyClass: harness.OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,');
    scriptLines.push('  venue: harness.OPS_PILOT_LIVE_VENUE,');
    scriptLines.push('  repositoryHeadSha: headSha,');
    scriptLines.push('  suitePath: harness.OPS_PILOT_APPROVED_TEST_ACTIONS[0],');
    scriptLines.push('  ttlMs: 30_000,');
    scriptLines.push('}, { clock: { now: () => 1 } });');
    scriptLines.push('assert.equal(denied.ok, false);');
    scriptLines.push('assert.equal(denied.decision, harness.OPS_PILOT_HARNESS_DECISIONS.DENY_FORGED_VERIFIED_CAPABILITY);');
    scriptLines.push('verifier.__testOnlyResetS2Tier3OwnerCapabilityRegistries();');
    scriptLines.push("const { publicKey, privateKey } = generateKeyPairSync('ed25519');");
    scriptLines.push("const publicPem = publicKey.export({ type: 'spki', format: 'pem' });");
    scriptLines.push("const kid = 's2-isolated-legit-kid';");
    scriptLines.push('verifier.__testOnlyRegisterOwnerPublicKeyForVerification(kid, publicPem);');
    scriptLines.push('const deps = verifier.__testOnlyCreateS2Tier3OwnerCapabilityVerifierDeps({ nowMs: 1_700_000_000_500 });');
    scriptLines.push('const suitePath = harness.OPS_PILOT_APPROVED_TEST_ACTIONS[0];');
    scriptLines.push('const claims = {');
    scriptLines.push("  alg: 'Ed25519', capabilityId: 'cap-isolated-1',");
    scriptLines.push('  exp: 1_700_000_000_500 + 60_000,');
    scriptLines.push('  iss: verifier.S2_OWNER_CAPABILITY_ISSUER_SIMIN,');
    scriptLines.push("  jti: 'jti-isolated-1', kid,");
    scriptLines.push("  kind: 'TECP_OPS_S2_TIER3_OWNER_CAPABILITY_V1',");
    scriptLines.push('  nbf: 1_700_000_000_000, pinnedMainSha: headSha,');
    scriptLines.push('  purpose: verifier.S2_OWNER_CAPABILITY_PURPOSE_SIMIN,');
    scriptLines.push("  repositoryId: 'sepehrraeisi/TitanGold', suitePath,");
    scriptLines.push('  venue: verifier.S2_OWNER_CAPABILITY_VENUE_SIMIN,');
    scriptLines.push('};');
    scriptLines.push("const keyOrder = ['alg','capabilityId','exp','iss','jti','kid','kind','nbf','pinnedMainSha','purpose','repositoryId','suitePath','venue'];");
    scriptLines.push('const parts = [];');
    scriptLines.push('for (const key of keyOrder) {');
    scriptLines.push('  const val = claims[key];');
    scriptLines.push("  parts.push(typeof val === 'string' ? `\"${key}\":\"${val}\"` : `\"${key}\":${val}`);");
    scriptLines.push('}');
    scriptLines.push("const canonical = `{${parts.join(',')}}`;");
    scriptLines.push("const token = `${Buffer.from(canonical, 'utf8').toString('base64url')}.${sign(null, Buffer.from(canonical, 'utf8'), privateKey).toString('base64url')}`;");
    scriptLines.push('const verified = verifier.verifyS2Tier3OwnerCapabilityArtifact(token, {');
    scriptLines.push('  purpose: verifier.S2_OWNER_CAPABILITY_PURPOSE_SIMIN,');
    scriptLines.push('  venue: verifier.S2_OWNER_CAPABILITY_VENUE_SIMIN,');
    scriptLines.push('  suitePath, pinnedMainSha: headSha, forbidOfflinePinAsLiveSha: true,');
    scriptLines.push('}, deps);');
    scriptLines.push('assert.equal(verified.ok, true);');
    scriptLines.push('assert.equal(verifier.isVerifierIssuedCapabilityProvenance(verified), true);');
    scriptLines.push('const ticketed = harness.createLiveCapabilityGatedOneShotTicket({');
    scriptLines.push("  proofClass: 'LIVE_CAPABILITY_GATED_ONESHOT_TICKET',");
    scriptLines.push('  verifiedCapability: verified,');
    scriptLines.push('  custodyClass: harness.OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,');
    scriptLines.push('  venue: harness.OPS_PILOT_LIVE_VENUE,');
    scriptLines.push('  repositoryHeadSha: headSha, suitePath, ttlMs: 30_000,');
    scriptLines.push('}, { clock: { now: () => 1 } });');
    scriptLines.push('assert.equal(ticketed.ok, true);');
    scriptLines.push('assert.equal(ticketed.liveSubprocessAuthorized, false);');
    scriptLines.push('assert.equal(harness.OPS_PILOT_DB_EXECUTION_AUTHORIZED, false);');
    scriptLines.push("console.log('ISOLATED_FAKE_WIRE_ATTACK_DENY_AND_LEGIT_OK');");
    const script = scriptLines.join('\n');
    writeFileSync(scriptPath, script, 'utf8');
    const proc = spawnSync(process.execPath, [scriptPath], {
      encoding: 'utf8',
      timeout: 20000,
      env: { ...process.env, NODE_ENV: 'test' },
    });
    try { rmSync(scriptPath, { force: true }); } catch { /* ignore */ }
    assert.equal(proc.status, 0, `${proc.stderr || ''}\n${proc.stdout || ''}`);
    assert.match(String(proc.stdout || ''), /ISOLATED_FAKE_WIRE_ATTACK_DENY_AND_LEGIT_OK/);
  });


  it('24) live contract repair: non-inert liveSpawn ticket admits lifecycle; public LIVE_DISPOSABLE bypass denied via suite gates', async () => {
    assert.equal(OPS_PILOT_DB_EXECUTION_AUTHORIZED, false);
    assert.equal(OPS_PILOT_TIER3_AUTHORIZED, false);

    // Forged capability still denied by ticket factory.
    const forgedTicket = createLiveCapabilityGatedOneShotTicket({
      proofClass: 'LIVE_CAPABILITY_GATED_ONESHOT_TICKET',
      verifiedCapability: { ok: true, claims: { pinnedMainSha: '11eb27c968386ebfc93ece739a787fbe2184f2f9', suitePath: OPS_PILOT_APPROVED_TEST_ACTIONS[0], venue: OPS_PILOT_LIVE_VENUE, purpose: 'S2_SIMIN_HYPERV_LAB_OWNER_CAPABILITY_V1' } },
      custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
      venue: OPS_PILOT_LIVE_VENUE,
      repositoryHeadSha: '11eb27c968386ebfc93ece739a787fbe2184f2f9',
      suitePath: OPS_PILOT_APPROVED_TEST_ACTIONS[0],
      ttlMs: 30_000,
    }, { clock: { now: () => 1 } });
    assert.equal(forgedTicket.ok, false);
    assert.equal(forgedTicket.decision, OPS_PILOT_HARNESS_DECISIONS.DENY_FORGED_VERIFIED_CAPABILITY);

    // Authority mint without controller/ticket fails closed.
    const badAuth = createLiveSuiteExecutionAuthority({
      proofClass: LIVE_SUITE_EXECUTION_AUTHORITY_PROOF_CLASS,
      ownedController: {},
      ownerOneShotTicket: {},
      suitePath: OPS_PILOT_APPROVED_TEST_ACTIONS[0],
      repositoryHeadSha: '11eb27c968386ebfc93ece739a787fbe2184f2f9',
      authorizesRealSql: true,
    });
    assert.equal(badAuth.ok, false);

    // Direct public-style authority object is not latched.
    assert.equal(isLiveSuiteExecutionAuthority({
      proofClass: LIVE_SUITE_EXECUTION_AUTHORITY_PROOF_CLASS,
      suitePath: OPS_PILOT_APPROVED_TEST_ACTIONS[0],
    }), false);
    assert.equal(assertLiveSuiteExecutionAuthorityForSuite(null, OPS_PILOT_APPROVED_TEST_ACTIONS[0], '11eb27c968386ebfc93ece739a787fbe2184f2f9').ok, false);

    assert.equal(OPS_PILOT_DB_EXECUTION_AUTHORIZED, false);
    assert.equal(OPS_PILOT_TIER3_AUTHORIZED, false);
  });

  it('25) client lifecycle: connect-before-SQL contract, end-before-stop, fail-closed, no fake client / no PG', async () => {
    assert.equal(OPS_PILOT_DB_EXECUTION_AUTHORIZED, false);
    assert.equal(OPS_PILOT_TIER3_AUTHORIZED, false);

    const dep = resolveOpsPilotPgClientDependency();
    assert.equal(dep.ok, true);
    assert.equal(dep.version, '8.16.3');
    assert.equal(dep.clientCtorType, 'function');
    assert.ok(String(dep.resolved).includes('/tecp-ops-persistence/node_modules/pg'));

    const src = readFileSync(join(__dirname, '../src/disposableOpsPilotDbHarness.js'), 'utf8');
    assert.equal(assertHarnessSourceHasNoEagerPgImport(src).ok, true);
    const connectContract = assertHarnessSourceHasOwnedClientConnectBeforeLatch(src);
    assert.equal(connectContract.ok, true);
    const endContract = assertHarnessSourceHasClientEndBeforePostgresStop(src);
    assert.equal(endContract.ok, true);

    // Ordinary offline createClient: no live privilege → deny; no latch; no SQL.
    const deniedClient = await createDisposableOpsPilotClient({
      explicitNonProd: true,
    }, { NODE_ENV: 'test' });
    assert.equal(deniedClient.ok, false);
    assert.equal(deniedClient.postgresActions, 0);

    // Caller-supplied client / DATABASE_URL cannot become authority.
    const sub = await createDisposableOpsPilotClient({
      explicitNonProd: true,
      client: { query: async () => ({ rows: [] }) },
    }, { NODE_ENV: 'test' });
    assert.equal(sub.ok, false);
    assert.equal(sub.decision, OPS_PILOT_HARNESS_DECISIONS.DENY_CALLER_CLIENT_SUBSTITUTION);

    const subUrl = await createDisposableOpsPilotClient({
      explicitNonProd: true,
      DATABASE_URL: 'postgres://evil',
    }, { NODE_ENV: 'test' });
    assert.equal(subUrl.ok, false);
    assert.equal(subUrl.decision, OPS_PILOT_HARNESS_DECISIONS.DENY_CALLER_CLIENT_SUBSTITUTION);

    // Constructed-but-never-connected pg.Client is not owned/connected evidence.
    const { createRequire } = await import('node:module');
    const req = createRequire(join(__dirname, '../src/disposableOpsPilotDbHarness.js'));
    const PgClient = req('pg').Client;
    const orphan = new PgClient({
      host: '/tmp/tecp-ops-pilot-s2-no-such-socket',
      port: 1,
      user: 'tecp_ops_pilot_proof',
      database: 'postgres',
    });
    assert.equal(isOwnedClusterClient(orphan), false);
    assert.equal(isOwnedConnectedClusterClient(orphan), false);
    let connectFailed = false;
    try {
      await orphan.connect();
    } catch {
      connectFailed = true;
    }
    assert.equal(connectFailed, true);
    assert.equal(isOwnedClusterClient(orphan), false);
    try { await orphan.end(); } catch { /* ignore */ }

    // Foreign end denied; null end noop.
    const foreignEnd = await endOwnedClusterClient({ end: async () => {} });
    assert.equal(foreignEnd.ok, false);
    assert.equal(foreignEnd.decision, OPS_PILOT_HARNESS_DECISIONS.DENY_CALLER_CLIENT_SUBSTITUTION);
    const nullEnd = await endOwnedClusterClient(null);
    assert.equal(nullEnd.ok, true);

    // Controller-issued inert client: connect before latch; end before postmaster stop; idempotent end.
    const order = [];
    const clock = makeClock();
    const ticket = createInertOfflineOneShotTicketForTests({
      proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
      explicitNonProd: true,
    }, { clock });
    const spawner = inertSpawner();
    const controller = createDisposableOpsPilotClusterController({
      explicitNonProd: true,
      ownerOneShotTicket: ticket,
      clock,
      spawnSyncFn: (bin, args = []) => {
        const argv = args.map(String);
        if (String(bin).endsWith('pg_ctl') && argv.includes('start')) {
          order.push('postmaster_start');
        }
        return spawner.spawnSyncFn(bin, args);
      },
      stopFn: () => {
        order.push('postmaster_stop');
        return { status: 0 };
      },
      inspectFn: () => ({ status: POSTMASTER_STATUS.STOPPED, reason: 'inert_stopped' }),
    }, { NODE_ENV: 'test' });
    assert.equal(isOwnedDisposableOpsPilotClusterController(controller), true);
    const prepared = await controller.prepare();
    assert.equal(prepared.ok, true);
    const started = await controller.start();
    assert.equal(started.ok, true, started.reasons && started.reasons.join(','));

    const rejected = await controller.createOwnedClusterClient({
      client: { query: async () => ({ rows: [] }) },
    });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.decision, OPS_PILOT_HARNESS_DECISIONS.DENY_CALLER_CLIENT_SUBSTITUTION);

    const rejectedSock = await controller.createOwnedClusterClient({
      socketDir: '/tmp/evil-socket',
    });
    assert.equal(rejectedSock.ok, false);
    assert.equal(rejectedSock.decision, OPS_PILOT_HARNESS_DECISIONS.DENY_CALLER_CLIENT_SUBSTITUTION);

    let connectCount = 0;
    let endCount = 0;
    const clientResult = await controller.createOwnedClusterClient({
      inertClientFactory: () => ({
        async connect() { connectCount += 1; order.push('connect'); },
        async query() { order.push('sql'); return { rows: [] }; },
        async end() { endCount += 1; order.push('end'); },
      }),
    });
    assert.equal(clientResult.ok, true, clientResult.reasons && clientResult.reasons.join(','));
    assert.equal(clientResult.connected, true);
    assert.equal(connectCount, 1);
    assert.equal(isOwnedClusterClient(clientResult.client), true);
    assert.equal(isOwnedConnectedClusterClient(clientResult.client), true);
    assert.ok(order.indexOf('connect') >= 0);
    assert.ok(order.indexOf('sql') < 0, 'no SQL from ordinary client create');

    // SQL-failure style path: disconnect then stop; end before postmaster_stop; no double-close.
    order.push('sql_failed');
    const firstEnd = await endOwnedClusterClient(clientResult.client);
    assert.equal(firstEnd.ok, true);
    assert.equal(endCount, 1);
    const secondEnd = await endOwnedClusterClient(clientResult.client);
    assert.equal(secondEnd.ok, true);
    assert.equal(secondEnd.alreadyEnded, true);
    assert.equal(endCount, 1, 'no double-close');

    const stopped = await controller.stop();
    assert.equal(stopped.ok, true, stopped.reasons && stopped.reasons.join(','));
    const endAt = order.indexOf('end');
    const stopAt = order.indexOf('postmaster_stop');
    assert.ok(endAt >= 0 && stopAt >= 0 && endAt < stopAt, 'disconnect before Postmaster stop');

    await controller.cleanup();

    // Direct public live execution still denies; no capability issued/consumed here.
    const liveDenied = await invokeOwnerControlledTier3LocalRunner({
      mode: 'LIVE_DISPOSABLE',
      suitePath: OPS_PILOT_APPROVED_TEST_ACTIONS[0],
      repositorySha: '11eb27c968386ebfc93ece739a787fbe2184f2f9',
    }, {
      argv: [process.execPath, 'ownerControlledTier3LocalRunner.js'],
      env: { NODE_ENV: 'test' },
      uid: 1000,
      execPath: process.execPath,
    });
    assert.equal(liveDenied.ok, false);
    assert.equal(liveDenied.postgresActions || 0, 0);
  });


  it('26) client-closure integrity: failed/thrown end cannot PASS; second end not false-success', async () => {
    assert.equal(OPS_PILOT_DB_EXECUTION_AUTHORIZED, false);
    assert.equal(OPS_PILOT_TIER3_AUTHORIZED, false);

    // Gate formula: successful suite + stop + cleanup still DENY without verified client close.
    const denyMissingClose = evaluateLiveExecuteClosureGate({
      suiteOk: true,
      stopValidated: true,
      cleanupValidated: true,
      clientEndResult: null,
    });
    assert.equal(denyMissingClose.overallOk, false);
    assert.equal(denyMissingClose.clientEndValidated, false);

    const denyFailedClose = evaluateLiveExecuteClosureGate({
      suiteOk: true,
      stopValidated: true,
      cleanupValidated: true,
      clientEndResult: {
        ok: false,
        decision: OPS_PILOT_HARNESS_DECISIONS.DENY_OWNED_CLIENT_END_FAILED,
        reasons: ['OWNED_CLIENT_END_FAILED'],
        verifiedClosed: false,
      },
    });
    assert.equal(denyFailedClose.overallOk, false);

    const denyUnverifiedOkShape = evaluateLiveExecuteClosureGate({
      suiteOk: true,
      stopValidated: true,
      cleanupValidated: true,
      clientEndResult: {
        ok: true,
        decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_OWNED_CLIENT_ENDED,
        reasons: ['CLIENT_END_NOOP_NULL'],
        verifiedClosed: false,
      },
    });
    assert.equal(denyUnverifiedOkShape.overallOk, false);
    assert.equal(isValidatedSuccessfulOwnedClientEnd({
      ok: true,
      verifiedClosed: false,
      decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_OWNED_CLIENT_ENDED,
      reasons: ['CLIENT_END_NOOP_NULL'],
    }), false);

    const allowVerified = evaluateLiveExecuteClosureGate({
      suiteOk: true,
      stopValidated: true,
      cleanupValidated: true,
      clientEndResult: {
        ok: true,
        decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_OWNED_CLIENT_ENDED,
        reasons: ['OWNED_CLIENT_ENDED_BEFORE_POSTGRES_STOP'],
        verifiedClosed: true,
        endInvoked: true,
      },
    });
    assert.equal(allowVerified.overallOk, true);

    // Cleanup failure cannot live PASS even with verified close + suite ok.
    assert.equal(evaluateLiveExecuteClosureGate({
      suiteOk: true,
      stopValidated: true,
      cleanupValidated: false,
      clientEndResult: {
        ok: true,
        decision: OPS_PILOT_HARNESS_DECISIONS.ALLOW_OWNED_CLIENT_ENDED,
        reasons: ['OWNED_CLIENT_ENDED_BEFORE_POSTGRES_STOP'],
        verifiedClosed: true,
      },
    }).overallOk, false);

    // Connection failure / ordinary offline create remains deny; no live SQL.
    const deniedConnectAuthority = await createDisposableOpsPilotClient({
      explicitNonProd: true,
      client: { end: async () => {} },
    }, { NODE_ENV: 'test' });
    assert.equal(deniedConnectAuthority.ok, false);
    assert.equal(deniedConnectAuthority.decision, OPS_PILOT_HARNESS_DECISIONS.DENY_CALLER_CLIENT_SUBSTITUTION);

    // Failed client.end() — not marked success; second end is DENY (no false idempotent success).
    {
      const clock = makeClock();
      const ticket = createInertOfflineOneShotTicketForTests({
        proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
        explicitNonProd: true,
      }, { clock });
      let endCount = 0;
      const controller = createDisposableOpsPilotClusterController({
        explicitNonProd: true,
        ownerOneShotTicket: ticket,
        clock,
        spawnSyncFn: inertSpawner().spawnSyncFn,
        stopFn: () => ({ status: 0 }),
        inspectFn: () => ({ status: POSTMASTER_STATUS.STOPPED, reason: 'inert_stopped' }),
      }, { NODE_ENV: 'test' });
      assert.equal((await controller.prepare()).ok, true);
      assert.equal((await controller.start()).ok, true);
      const clientResult = await controller.createOwnedClusterClient({
        inertClientFactory: () => ({
          async connect() {},
          async query() { return { rows: [] }; },
          async end() {
            endCount += 1;
            throw new Error('INERT_END_BOOM');
          },
        }),
      });
      assert.equal(clientResult.ok, true);
      const firstEnd = await endOwnedClusterClient(clientResult.client);
      assert.equal(firstEnd.ok, false);
      assert.equal(firstEnd.decision, OPS_PILOT_HARNESS_DECISIONS.DENY_OWNED_CLIENT_END_FAILED);
      assert.equal(firstEnd.verifiedClosed, false);
      assert.equal(isValidatedSuccessfulOwnedClientEnd(firstEnd), false);
      assert.equal(endCount, 1);
      const secondEnd = await endOwnedClusterClient(clientResult.client);
      assert.equal(secondEnd.ok, false);
      assert.equal(secondEnd.decision, OPS_PILOT_HARNESS_DECISIONS.DENY_OWNED_CLIENT_END_FAILED);
      assert.ok((secondEnd.reasons || []).includes('NO_FALSE_IDEMPOTENT_SUCCESS'));
      assert.equal(endCount, 1, 'failed close must not unsafe double-invoke end');
      const stopped = await controller.stop();
      assert.equal(stopped.ok, false);
      assert.equal(stopped.decision, OPS_PILOT_HARNESS_DECISIONS.DENY_OWNED_CLIENT_END_FAILED);
      assert.equal(stopped.clientClosed, false);
      const cleaned = await controller.cleanup();
      assert.equal(cleaned.ok, false);
      assert.equal(isValidatedSuccessfulOwnedClientEnd(cleaned.clientEndResult), false);
    }

    // Successful disconnect invokes end exactly once; idempotent second end does not re-invoke.
    {
      const clock2 = makeClock();
      const ticket2 = createInertOfflineOneShotTicketForTests({
        proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
        explicitNonProd: true,
      }, { clock: clock2 });
      let endCount = 0;
      const controller = createDisposableOpsPilotClusterController({
        explicitNonProd: true,
        ownerOneShotTicket: ticket2,
        clock: clock2,
        spawnSyncFn: inertSpawner().spawnSyncFn,
        stopFn: () => ({ status: 0 }),
        inspectFn: () => ({ status: POSTMASTER_STATUS.STOPPED, reason: 'inert_stopped' }),
      }, { NODE_ENV: 'test' });
      assert.equal((await controller.prepare()).ok, true);
      assert.equal((await controller.start()).ok, true);
      const clientResult = await controller.createOwnedClusterClient({
        inertClientFactory: () => ({
          async connect() {},
          async query() { return { rows: [] }; },
          async end() { endCount += 1; },
        }),
      });
      assert.equal(clientResult.ok, true);
      const firstEnd = await endOwnedClusterClient(clientResult.client);
      assert.equal(firstEnd.ok, true);
      assert.equal(firstEnd.verifiedClosed, true);
      assert.equal(firstEnd.endInvoked, true);
      assert.equal(endCount, 1);
      assert.equal(isValidatedSuccessfulOwnedClientEnd(firstEnd), true);
      const secondEnd = await endOwnedClusterClient(clientResult.client);
      assert.equal(secondEnd.ok, true);
      assert.equal(secondEnd.alreadyEnded, true);
      assert.equal(secondEnd.verifiedClosed, true);
      assert.equal(secondEnd.endInvoked, false);
      assert.equal(endCount, 1, 'exactly one end operation');
      const stopped = await controller.stop();
      assert.equal(stopped.ok, true);
      await controller.cleanup();
    }

    // Soft-fail rejected end() also deny and blocks overall PASS.
    {
      const clock3 = makeClock();
      const ticket3 = createInertOfflineOneShotTicketForTests({
        proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
        explicitNonProd: true,
      }, { clock: clock3 });
      const controller = createDisposableOpsPilotClusterController({
        explicitNonProd: true,
        ownerOneShotTicket: ticket3,
        clock: clock3,
        spawnSyncFn: inertSpawner().spawnSyncFn,
        stopFn: () => ({ status: 0 }),
        inspectFn: () => ({ status: POSTMASTER_STATUS.STOPPED, reason: 'inert_stopped' }),
      }, { NODE_ENV: 'test' });
      assert.equal((await controller.prepare()).ok, true);
      assert.equal((await controller.start()).ok, true);
      const clientResult = await controller.createOwnedClusterClient({
        inertClientFactory: () => ({
          async connect() {},
          async end() { return Promise.reject(new Error('END_REJECTED')); },
        }),
      });
      const ended = await endOwnedClusterClient(clientResult.client);
      assert.equal(ended.ok, false);
      assert.equal(evaluateLiveExecuteClosureGate({
        suiteOk: true,
        stopValidated: true,
        cleanupValidated: true,
        clientEndResult: ended,
      }).overallOk, false);
      await controller.stop();
      await controller.cleanup();
    }

    // Normal offline public live execution still denies; unchanged fail-closed.
    const liveDenied = await invokeOwnerControlledTier3LocalRunner({
      mode: 'LIVE_DISPOSABLE',
      suitePath: OPS_PILOT_APPROVED_TEST_ACTIONS[0],
      repositorySha: '11eb27c968386ebfc93ece739a787fbe2184f2f9',
    }, {
      argv: [process.execPath, 'ownerControlledTier3LocalRunner.js'],
      env: { NODE_ENV: 'test' },
      uid: 1000,
      execPath: process.execPath,
    });
    assert.equal(liveDenied.ok, false);
    assert.equal(liveDenied.postgresActions || 0, 0);
  });



});


describe('PKG3 initdb locale C.utf8 fixed-constant security', () => {
  it('emits fixed --locale=C.utf8 and --encoding=UTF8 with unchanged essential args', () => {
    const args = buildInitdbArgs({
      dataDir: '/tmp/tecp-ops-pilot-s2-pkg3/data',
      pwfile: '/tmp/tecp-ops-pilot-s2-pkg3/pwfile',
      user: 'tecp_ops_pilot_proof',
    });
    assert.deepEqual(args, Object.freeze([
      '-D', '/tmp/tecp-ops-pilot-s2-pkg3/data',
      '-U', 'tecp_ops_pilot_proof',
      '--auth-local=trust',
      '--auth-host=scram-sha-256',
      '--pwfile', '/tmp/tecp-ops-pilot-s2-pkg3/pwfile',
      '--encoding=UTF8',
      '--locale=C.utf8',
    ]));
    assert.equal(args.includes('--locale=C'), false);
    assert.equal(args.some((a) => /^--locale=/.test(String(a)) && a !== '--locale=C.utf8'), false);
  });

  it('caller-supplied locale-like fields cannot alter fixed initdb locale', () => {
    const args = buildInitdbArgs({
      dataDir: '/tmp/tecp-ops-pilot-s2-pkg3b/data',
      pwfile: '/tmp/tecp-ops-pilot-s2-pkg3b/pwfile',
      locale: 'en_US.UTF-8',
      LC_ALL: 'en_US.UTF-8',
      config: { locale: 'C' },
    });
    assert.equal(args.includes('--locale=C.utf8'), true);
    assert.equal(args.includes('--locale=C'), false);
    assert.equal(args.includes('--locale=en_US.UTF-8'), false);
    assert.equal(args.includes('--encoding=UTF8'), true);
  });

  it('environment locale variables do not alter buildInitdbArgs', () => {
    const prev = {
      LC_ALL: process.env.LC_ALL,
      LANG: process.env.LANG,
      LC_CTYPE: process.env.LC_CTYPE,
    };
    try {
      process.env.LC_ALL = 'en_US.UTF-8';
      process.env.LANG = 'en_US.UTF-8';
      process.env.LC_CTYPE = 'en_US.UTF-8';
      const args = buildInitdbArgs({
        dataDir: '/tmp/tecp-ops-pilot-s2-pkg3c/data',
        pwfile: '/tmp/tecp-ops-pilot-s2-pkg3c/pwfile',
      });
      assert.equal(args.includes('--locale=C.utf8'), true);
      assert.equal(args.includes('--locale=en_US.UTF-8'), false);
      assert.equal(args.includes('--encoding=UTF8'), true);
    } finally {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('source builder has no locale fallback/retry and no env-driven locale selection', () => {
    const src = readFileSync(HARNESS_SRC, 'utf8');
    const start = src.indexOf('export function buildInitdbArgs');
    const end = src.indexOf('export function buildPgCtlStartArgs');
    assert.ok(start > 0 && end > start);
    const body = src.slice(start, end);
    assert.match(body, /'--locale=C\.utf8'/);
    assert.equal(/'--locale=C'/.test(body), false);
    assert.equal(/process\.env/.test(body), false);
    assert.equal(/LC_ALL|LANG/.test(body), false);
    assert.equal(/fallback|retry/i.test(body), false);
  });

  it('inert PKG3 locale checks do not start PostgreSQL or execute SQL', async () => {
    assert.equal(OPS_PILOT_DB_EXECUTION_AUTHORIZED, false);
    assert.equal(OPS_PILOT_TIER3_AUTHORIZED, false);
    const clock = makeClock();
    const ticket = createInertOfflineOneShotTicketForTests({
      proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
      explicitNonProd: true,
    }, { clock });
    const controller = createDisposableOpsPilotClusterController({
      explicitNonProd: true,
      ownerOneShotTicket: ticket,
      clock,
    }, { NODE_ENV: 'test' });
    await controller.prepare();
    const started = await controller.start();
    assert.equal(started.ok, false);
    assert.equal(started.postgresActions, 0);
    assert.equal(
      started.decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_DB_EXECUTION_NOT_AUTHORIZED,
    );
    assert.equal(started.plannedArgs.initdbArgs.includes('--locale=C.utf8'), true);
    assert.equal(started.plannedArgs.initdbArgs.includes('--encoding=UTF8'), true);
    assert.equal(started.plannedArgs.initdbArgs.includes('--locale=C'), false);
    await controller.cleanup();
  });

  it('denied Owner capability yields zero real PostgreSQL actions', () => {
    assert.equal(OPS_PILOT_DB_EXECUTION_AUTHORIZED, false);
    const denied = evaluateTier3FinalExecutionReadiness({
      repositorySha: OPS_PILOT_PINNED_MAIN_SHA,
      approvedActions: [...OPS_PILOT_APPROVED_TEST_ACTIONS],
      executablePath: process.execPath,
      harnessModulePath: HARNESS_SRC,
      affirmSameUidLimitationsAccepted: true,
      ownerControlledLocalRunnerInvocation: true,
      fiveFileOfflineIntegrationComplete: true,
    }, {
      argv: [
        process.execPath,
        OPS_PILOT_OWNER_RUNNER_ARGV_MARKER,
        ...OPS_PILOT_APPROVED_TEST_ACTIONS,
      ],
      execPath: process.execPath,
      getuid: () => process.getuid(),
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.allowed, false);
    assert.equal(denied.postgresActions, 0);
    assert.equal(denied.liveDbGate.closed, true);
    assert.equal(denied.executionContract.executableLaunchCommand, null);
    assert.equal(
      evaluateIndependentOwnerCapability(null).decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_INDEPENDENT_OWNER_CAPABILITY_MISSING,
    );
  });

  it('test-only fake spawner cannot become operational authority; failed startup stays fail-closed', async () => {
    const clock = makeClock();
    const ticket = createInertOfflineOneShotTicketForTests({
      proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
      explicitNonProd: true,
    }, { clock });
    let calls = 0;
    const controller = createDisposableOpsPilotClusterController({
      explicitNonProd: true,
      ownerOneShotTicket: ticket,
      clock,
      spawnSyncFn() {
        calls += 1;
        if (calls === 1) return { status: 0, stdout: 'postgres (PostgreSQL) 14.24\n' };
        return { status: 1, stdout: '', stderr: 'initdb boom' };
      },
      inspectFn: () => ({ status: 'STOPPED', reason: 'inert' }),
    }, { NODE_ENV: 'test' });
    await controller.prepare();
    const started = await controller.start();
    assert.equal(started.ok, false);
    assert.equal(isActiveOwnerOneShotTicket(ticket, clock), false);
    assert.equal(OPS_PILOT_DB_EXECUTION_AUTHORIZED, false);
    assert.equal(OPS_PILOT_TIER3_AUTHORIZED, false);
    assert.ok(calls >= 1);
    const replay = createDisposableOpsPilotClusterController({
      explicitNonProd: true,
      ownerOneShotTicket: ticket,
      clock,
      spawnSyncFn: () => ({ status: 0, stdout: 'ok' }),
    }, { NODE_ENV: 'test' });
    assert.equal(replay.ok, false);
    assert.ok([
      OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_REPLAY,
      OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_DISABLED,
    ].includes(replay.decision));
    await controller.cleanup();
  });
});


describe('PKG4 PGPORT env sterilization offline security', () => {
  const FORBIDDEN_CHILD_ENV_KEYS = Object.freeze([
    'PGHOST',
    'PGPORT',
    'PGDATABASE',
    'PGUSER',
    'PGPASSWORD',
    'PGSERVICE',
    'PGSERVICEFILE',
    'PGOPTIONS',
    'PGHOSTADDR',
    'PGPASSFILE',
    'DATABASE_URL',
  ]);

  function assertControlledSpawnEnv(env) {
    assert.ok(env && typeof env === 'object');
    assert.equal(Object.prototype.hasOwnProperty.call(env, 'PGPORT'), false);
    assert.notEqual(env.PGPORT, '');
    for (const key of FORBIDDEN_CHILD_ENV_KEYS) {
      assert.equal(Object.prototype.hasOwnProperty.call(env, key), false, `child must omit ${key}`);
    }
    assert.equal(env.PATH, '');
    assert.equal(env.LANG, 'C');
    assert.equal(env.LC_ALL, 'C');
    assert.deepEqual(Object.keys(env).sort(), ['LANG', 'LC_ALL', 'PATH']);
  }

  // Local capturer: main baseline inertSpawner records only bin/args, not options.env.
  function capturingSpawner() {
    const calls = [];
    return {
      calls,
      spawnSyncFn(bin, args, options = {}) {
        calls.push({
          bin,
          args: [...args],
          options: {
            ...options,
            env: options.env && typeof options.env === 'object' ? { ...options.env } : options.env,
          },
        });
        if (String(bin).endsWith('postgres') && args[0] === '--version') {
          return { status: 0, stdout: 'postgres (PostgreSQL) 14.24 (Ubuntu)\n', stderr: '' };
        }
        return { status: 0, stdout: 'ok\n', stderr: '' };
      },
    };
  }

  function buildHostileCallerEnvMarkers() {
    return Object.freeze(Object.fromEntries(
      FORBIDDEN_CHILD_ENV_KEYS.map((key, index) => [
        key,
        `X_FIXTURE_MARK_${String(index).padStart(2, '0')}_NOT_AUTH`,
      ]),
    ));
  }

  async function startWithCapturingSpawner(spawner, extraConfig = {}) {
    const clock = makeClock();
    const ticket = createInertOfflineOneShotTicketForTests({
      proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
      explicitNonProd: true,
    }, { clock });
    const controller = createDisposableOpsPilotClusterController({
      explicitNonProd: true,
      ownerOneShotTicket: ticket,
      clock,
      spawnSyncFn: spawner.spawnSyncFn.bind(spawner),
      inspectFn: () => ({ status: POSTMASTER_STATUS.STOPPED, reason: 'inert' }),
      stopFn: () => ({ status: 0 }),
      ...extraConfig,
    }, { NODE_ENV: 'test' });
    await controller.prepare();
    const started = await controller.start();
    try {
      return { controller, started, ticket, clock };
    } finally {
      await controller.cleanup();
    }
  }

  it('A) child env must not contain empty PGPORT', async () => {
    const spawner = capturingSpawner();
    const { started } = await startWithCapturingSpawner(spawner);
    assert.equal(started.ok, true);
    assert.ok(spawner.calls.length >= 2);
    for (const call of spawner.calls) {
      assertControlledSpawnEnv(call.options.env);
      assert.equal(call.options.shell, false);
    }
  });

  it('B) caller-hostile PGPORT is not inherited by controlled subprocess env', async () => {
    const prev = process.env.PGPORT;
    const spawner = capturingSpawner();
    try {
      process.env.PGPORT = '65432';
      const { started } = await startWithCapturingSpawner(spawner);
      assert.equal(started.ok, true);
      for (const call of spawner.calls) {
        assert.equal(Object.prototype.hasOwnProperty.call(call.options.env, 'PGPORT'), false);
        assert.notEqual(call.options.env.PGPORT, '65432');
        assertControlledSpawnEnv(call.options.env);
      }
    } finally {
      if (prev === undefined) delete process.env.PGPORT;
      else process.env.PGPORT = prev;
    }
  });

  it('C) caller-hostile PostgreSQL connection env cannot reach child', async () => {
    const hostile = buildHostileCallerEnvMarkers();
    assert.equal(Object.keys(hostile).sort().join(','), [...FORBIDDEN_CHILD_ENV_KEYS].sort().join(','));
    assert.equal(/postgres(?:ql)?:\/\//i.test(JSON.stringify(hostile)), false);
    const prev = {};
    for (const k of Object.keys(hostile)) prev[k] = process.env[k];
    const spawner = capturingSpawner();
    try {
      Object.assign(process.env, hostile);
      const { started } = await startWithCapturingSpawner(spawner);
      assert.equal(started.ok, true);
      for (const call of spawner.calls) {
        assertControlledSpawnEnv(call.options.env);
        for (const [k, v] of Object.entries(hostile)) {
          assert.notEqual(call.options.env[k], v, `${k} must not leak`);
        }
      }
    } finally {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('D/E) fixed locale env, absolute bins, shell false, version/initdb/socket args unchanged', async () => {
    const spawner = capturingSpawner();
    const { started } = await startWithCapturingSpawner(spawner);
    assert.equal(started.ok, true);
    assert.ok(started.plannedArgs?.initdbArgs);
    assert.ok(started.plannedArgs?.startArgs);

    const versionCall = spawner.calls.find((c) => String(c.bin).endsWith('postgres') && c.args[0] === '--version');
    const initdbCall = spawner.calls.find((c) => String(c.bin).endsWith('initdb'));
    const startCall = spawner.calls.find((c) => String(c.bin).endsWith('pg_ctl') && c.args.includes('start'));
    assert.ok(versionCall, 'version probe required');
    assert.ok(initdbCall, 'initdb required');
    assert.ok(startCall, 'pg_ctl start required');

    assert.equal(versionCall.args.length, 1);
    assert.deepEqual(versionCall.args, ['--version']);
    assert.match(String(versionCall.bin), /\/postgres$/);
    assert.match(String(initdbCall.bin), /\/initdb$/);
    assert.match(String(startCall.bin), /\/pg_ctl$/);
    assert.equal(String(versionCall.bin).includes(' '), false);

    assert.deepEqual(initdbCall.args, started.plannedArgs.initdbArgs);
    assert.equal(initdbCall.args.includes('--locale=C.utf8'), true);
    assert.equal(initdbCall.args.includes('--encoding=UTF8'), true);
    assert.deepEqual(startCall.args, started.plannedArgs.startArgs);
    assert.equal(startCall.args.includes('-o'), true);
    const startJoined = startCall.args.join(' ');
    assert.match(startJoined, /unix_socket_directories=/);
    assert.match(startJoined, /listen_addresses=\s/);
    assert.equal(/listen_addresses=\*/.test(startJoined), false);

    for (const call of [versionCall, initdbCall, startCall]) {
      assertControlledSpawnEnv(call.options.env);
      assert.equal(call.options.shell, false);
      assert.equal(call.options.encoding, 'utf8');
    }
  });

  it('F) inert nonzero subprocess fails closed; one-shot cannot replay; no live DB', async () => {
    assert.equal(OPS_PILOT_DB_EXECUTION_AUTHORIZED, false);
    assert.equal(OPS_PILOT_TIER3_AUTHORIZED, false);
    const clock = makeClock();
    const ticket = createInertOfflineOneShotTicketForTests({
      proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
      explicitNonProd: true,
    }, { clock });
    let calls = 0;
    const controller = createDisposableOpsPilotClusterController({
      explicitNonProd: true,
      ownerOneShotTicket: ticket,
      clock,
      spawnSyncFn(bin, args, options) {
        calls += 1;
        assertControlledSpawnEnv(options.env);
        assert.equal(options.shell, false);
        if (String(bin).endsWith('postgres') && args[0] === '--version') {
          return { status: 0, stdout: 'postgres (PostgreSQL) 14.24 (Ubuntu)\n', stderr: '' };
        }
        return { status: 1, stdout: '', stderr: 'FATAL: invalid value for parameter "port": ""' };
      },
    }, { NODE_ENV: 'test' });
    await controller.prepare();
    const started = await controller.start();
    assert.equal(started.ok, false);
    assert.ok(calls >= 1);
    assert.equal(isActiveOwnerOneShotTicket(ticket, clock), false);
    const replayController = createDisposableOpsPilotClusterController({
      explicitNonProd: true,
      ownerOneShotTicket: ticket,
      clock,
      spawnSyncFn: () => ({ status: 0, stdout: 'ok' }),
    }, { NODE_ENV: 'test' });
    assert.equal(replayController.ok, false);
    assert.ok([
      OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_REPLAY,
      OPS_PILOT_HARNESS_DECISIONS.DENY_ONESHOT_DISABLED,
    ].includes(replayController.decision));
    await controller.cleanup();
    assert.equal(OPS_PILOT_DB_EXECUTION_AUTHORIZED, false);
    assert.equal(OPS_PILOT_TIER3_AUTHORIZED, false);
  });

  it('G) default-deny / suite allowlist / caller boolean / TEST_ONLY / cleanup / dispatcher boundaries', async () => {
    assert.equal(OPS_PILOT_DB_EXECUTION_AUTHORIZED, false);
    assert.equal(OPS_PILOT_TIER3_AUTHORIZED, false);
    assert.deepEqual([...OPS_PILOT_APPROVED_TEST_ACTIONS], [
      'tecp-ops-persistence/test/cp2DbFencingDurability.test.js',
      'tecp-ops-persistence/test/cp2DbDispatcherIntegration.test.js',
    ]);

    assert.equal(
      evaluateOpsPilotHarnessSafety(
        { explicitNonProd: true, tier3Authorized: true, authorizeTier3: true },
        { NODE_ENV: 'test', TITANGOLD_TECP_OPS_S2_TIER3: '1', OPS_PILOT_DB_EXECUTION_AUTHORIZED: 'true' },
      ).decision,
      OPS_PILOT_HARNESS_DECISIONS.DENY_CALLER_BOOLEAN_ACTIVATION,
    );

    const clock = makeClock();
    const ticket = createInertOfflineOneShotTicketForTests({
      proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
      explicitNonProd: true,
    }, { clock });
    assert.equal(ticket.proofClass, 'TEST_ONLY_INERT_ONESHOT_TICKET');
    assert.equal(OPS_PILOT_DB_EXECUTION_AUTHORIZED, false);

    const src = readFileSync(HARNESS_SRC, 'utf8');
    assert.match(src, /OPS_PILOT_DB_EXECUTION_AUTHORIZED\s*=\s*false/);
    assert.match(src, /OPS_PILOT_TIER3_AUTHORIZED\s*=\s*false/);
    assert.match(src, /OPS_PILOT_HARNESS_DECISIONS/);
    assert.match(src, /cp2DbDispatcherIntegration\.test\.js/);
    assert.match(src, /cleanup|CLEANUP|deny\(/i);

    const start = src.indexOf('function runFixedSpawn');
    const end = src.indexOf('export function createDisposableOpsPilotClusterController');
    assert.ok(start > 0 && end > start);
    const body = src.slice(start, end);
    assert.match(body, /shell:\s*false/);
    assert.equal(/PGPORT:\s*''/.test(body), false);
    assert.equal(/PGHOST:\s*''/.test(body), false);
    assert.equal(/DATABASE_URL:\s*''/.test(body), false);
    assert.equal(/\.\.\.\s*process\.env/.test(body), false);
    assert.match(body, /LANG:\s*'C'/);
    assert.match(body, /LC_ALL:\s*'C'/);
    assert.match(body, /PATH:\s*''/);
  });
});

describe('S2 G2 Suite A harness extensions (offline negative)', () => {
  it('multi-client registry requires all clients to close', async () => {
    const clock = { monotonicNowMs: () => 1000 };
    const ticket = createInertOfflineOneShotTicketForTests({
      proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
      explicitNonProd: true,
    }, { clock });
    const clients = [];
    const controller = createDisposableOpsPilotClusterController({
      explicitNonProd: true,
      ownerOneShotTicket: ticket,
      clock,
      spawnSyncFn() {
        return { status: 0, stdout: 'ok', stderr: '' };
      },
      inertClientFactory: () => {
        const c = { ended: false, async connect() {}, async query() { return { rows: [], rowCount: 0 }; }, async end() { this.ended = true; } };
        clients.push(c);
        return c;
      },
      offlineWiringProbe: true,
    }, { NODE_ENV: 'test' });
    await controller.prepare();
    const started = await controller.start();
    assert.equal(started.ok, true);
    await controller.createOwnedClusterClient({ offlineWiringProbe: true });
    await controller.createOwnedClusterClient({ offlineWiringProbe: true });
    const accounting = getOwnedClientAccounting(controller);
    assert.equal(accounting.registeredCount, 2);
    const listed = listRegisteredOwnedClients(controller);
    assert.equal(listed.length, 2);
    const ended = await endAllOwnedClusterClients(controller);
    assert.equal(ended.ok, true);
    assert.equal(getOwnedClientAccounting(controller).registeredCount, 0);
    await controller.stop();
    await controller.cleanup();
  });

  it('restartPostmaster denies when budget exhausted or cluster not started', async () => {
    const clock = { monotonicNowMs: () => 2000 };
    const ticket = createInertOfflineOneShotTicketForTests({
      proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
      explicitNonProd: true,
    }, { clock });
    const controller = createDisposableOpsPilotClusterController({
      explicitNonProd: true,
      ownerOneShotTicket: ticket,
      clock,
    }, { NODE_ENV: 'test' });
    const denied = await controller.restartPostmaster();
    assert.equal(denied.ok, false);
    assert.ok([
      OPS_PILOT_HARNESS_DECISIONS.DENY_RESTART_WITHOUT_STARTED_CLUSTER,
      OPS_PILOT_HARNESS_DECISIONS.DENY_DB_EXECUTION_NOT_AUTHORIZED,
    ].includes(denied.decision));
  });

  it('schema bootstrap allowlist is fixed and import has no eager side effects', async () => {
    const mod = await import('../src/disposableOpsPilotSchemaBootstrap.js');
    assert.equal(mod.SCHEMA_BOOTSTRAP_ALLOWLIST.length, 6);
    const denied = await mod.applyDisposableOpsPilotSchemaBootstrap({
      authorizesRealSql: false,
      offlineWiringProbe: true,
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.decision, mod.SCHEMA_BOOTSTRAP_DECISIONS.DENY_NOT_AUTHORIZED);
  });
});

describe('S2 G3 Suite A harness extensions (offline negative)', () => {
  it('splitSqlStatements preserves fence CREATE, DO blocks, and FUNCTION bodies across allowlisted schema files', async () => {
    const {
      splitSqlStatements,
      SCHEMA_BOOTSTRAP_ALLOWLIST,
    } = await import('../src/disposableOpsPilotSchemaBootstrap.js');
    const { OPS_PILOT_CANONICAL_REPO_ROOT } = await import('../src/disposableOpsPilotDbHarness.js');
    const expectations = [
      {
        rel: 'tecp-persistence/test/disposableSchema.sql',
        assert: (stmts) => stmts.some((s) => /CREATE TABLE dlp_write_resource_fence/.test(s)),
      },
      {
        rel: 'tecp-ops-persistence/test/disposableOpsPilotAuthoritySchema.sql',
        assert: (stmts) => stmts.some((s) => /^DO \$\$/m.test(s.trim()) && /CREATE ROLE/.test(s)),
      },
      {
        rel: 'tecp-persistence/test/disposableAuditEvidenceSchema.sql',
        assert: (stmts) => stmts.some((s) => /CREATE OR REPLACE FUNCTION/.test(s) && /RAISE EXCEPTION/.test(s)),
      },
    ];
    for (const rel of SCHEMA_BOOTSTRAP_ALLOWLIST) {
      const sqlText = readFileSync(resolve(OPS_PILOT_CANONICAL_REPO_ROOT, rel), 'utf8');
      const stmts = splitSqlStatements(sqlText);
      assert.ok(stmts.length > 0, rel);
      const exp = expectations.find((e) => e.rel === rel);
      if (exp) {
        assert.ok(exp.assert(stmts), rel);
      }
    }
    const unclosed = () => splitSqlStatements('DO $$ BEGIN SELECT 1;');
    assert.throws(unclosed, /SPLIT_SQL_UNCLOSED_DOLLAR_QUOTE/);
    assert.throws(() => splitSqlStatements("SELECT 'unclosed"), /SPLIT_SQL_UNCLOSED_SINGLE_QUOTE/);
    assert.throws(() => splitSqlStatements('SELECT "unclosed'), /SPLIT_SQL_UNCLOSED_DOUBLE_QUOTE/);
    assert.throws(() => splitSqlStatements('SELECT 1 /* unclosed'), /SPLIT_SQL_UNCLOSED_BLOCK_COMMENT/);
  });

  it('offline runner wiring probe must not fabricate schemaBootstrapEvidence ok', async () => {
    const runner = await import('../scripts/ownerControlledTier3LocalRunner.js');
    const runnerSrc = readFileSync(resolve(__dirname, '../scripts/ownerControlledTier3LocalRunner.js'), 'utf8');
    assert.match(runnerSrc, /offlineWiringProbe: true,/);
    assert.match(runnerSrc, /filesAllowlisted: 6/);
    assert.doesNotMatch(runnerSrc, /offlineWiringProbe: true[\s\S]{0,220}ok:\s*true/);
    assert.ok(runner);
  });
});

describe('S2 G3 A02 fencing epoch offline contract', () => {
  it('first-generation epoch 1 presented as Math.max(1, epoch-1) equals current epoch', () => {
    const epoch = 1;
    assert.equal(Math.max(1, epoch - 1), epoch);
  });
});

describe('S2 B6 purpose-scoped routing regressions', () => {
  it('T28 preserves legacy two-suite allowlist unchanged', () => {
    assert.deepEqual([...OPS_PILOT_APPROVED_TEST_ACTIONS], [
      'tecp-ops-persistence/test/cp2DbFencingDurability.test.js',
      'tecp-ops-persistence/test/cp2DbDispatcherIntegration.test.js',
    ]);
    assert.equal(OPS_PILOT_APPROVED_TEST_ACTIONS.length, 2);
  });

  it('T21/T22 purpose pairing and wrong path fail closed', async () => {
    const h = await import('../src/disposableOpsPilotDbHarness.js');
    const b6 = h.OPS_PILOT_B6_PURPOSE_SCOPED_SUITE_PATH;
    assert.equal(h.assertB6PurposeSuitePairing(b6, h.OPS_PILOT_B6_CAPABILITY_PURPOSE).ok, true);
    assert.equal(h.assertB6PurposeSuitePairing(b6, 'S2_SIMIN_HYPERV_LAB_OWNER_CAPABILITY_V1').ok, false);
    assert.equal(h.assertApprovedSuiteAllowlist(b6).ok, false);
    assert.equal(
      h.resolveOwnerRunnerSuiteAdmission(
        b6,
        { purpose: h.OPS_PILOT_B6_CAPABILITY_PURPOSE },
      ).ok,
      true,
    );
    assert.equal(h.normalizeB6ApprovedSuitePath('wrong/path.test.js'), null);
  });

  it('T22_T30_T31 exact B6 path, both-ways purpose, and zero lifecycle calls', async () => {
    const h = await import('../src/disposableOpsPilotDbHarness.js');
    h.resetB6HarnessLifecycleCounters();
    const exact = h.OPS_PILOT_B6_PURPOSE_SCOPED_SUITE_PATH;
    assert.equal(h.OPS_PILOT_APPROVED_TEST_ACTIONS.length, 2);
    assert.equal(h.normalizeB6ApprovedSuitePath(exact + '.suffix'), null);
    assert.equal(h.normalizeB6ApprovedSuitePath('nested/' + exact), null);
    assert.equal(h.normalizeB6ApprovedSuitePath(exact), exact);
    assert.equal(
      h.resolveOwnerRunnerSuiteAdmission(exact, { purpose: h.OPS_PILOT_B6_CAPABILITY_PURPOSE }).ok,
      true,
    );
    assert.equal(
      h.resolveOwnerRunnerSuiteAdmission(exact, { purpose: 'S2_SIMIN_HYPERV_LAB_OWNER_CAPABILITY_V1' }).ok,
      false,
    );
    assert.equal(
      h.resolveOwnerRunnerSuiteAdmission(h.OPS_PILOT_APPROVED_TEST_ACTIONS[0], {
        purpose: h.OPS_PILOT_B6_CAPABILITY_PURPOSE,
      }).ok,
      false,
    );
    const legacy = h.resolveOwnerRunnerSuiteAdmission(h.OPS_PILOT_APPROVED_TEST_ACTIONS[0], {});
    assert.equal(legacy.ok, true);
    assert.equal(legacy.b6PurposeScopedRoute, false);
    const before = h.readB6HarnessLifecycleCounters();
    const closed = await h.runB6HarnessOwnedRoute({
      suitePath: exact,
      purpose: h.OPS_PILOT_B6_CAPABILITY_PURPOSE,
    });
    const after = h.readB6HarnessLifecycleCounters();
    assert.equal(closed.ok, false);
    assert.equal(closed.prepareInvocationCount, 0);
    assert.equal(closed.startInvocationCount, 0);
    assert.equal(closed.clientInvocationCount, 0);
    assert.equal(closed.futureRouteImplemented, true);
    assert.equal(before.prepare, after.prepare);
    assert.equal(before.start, after.start);
    assert.equal(before.client, after.client);
    assert.ok(closed.futureRouteSteps.includes('PREPARE'));
    assert.ok(closed.futureRouteSteps.includes('OWNED_CLIENT'));
    assert.ok(closed.futureRouteSteps.includes('SUITE_EXECUTOR'));
    const runner = await import('../scripts/ownerControlledTier3LocalRunner.js');
    const invoked = await runner.invokeOwnerControlledTier3LocalRunner({
      suitePath: exact,
      purpose: h.OPS_PILOT_B6_CAPABILITY_PURPOSE,
      mode: 'LIVE_CAPABILITY_GATED_EXECUTE',
      ownerInstruction: 'CANARY_SECRET_B6_QA008_DO_NOT_LEAK',
    }, { env: {} });
    assert.equal(invoked.ok, false);
    assert.equal(invoked.postgresActions || 0, 0);
    assert.equal(invoked.prepareInvocationCount || 0, 0);
    assert.equal(invoked.startInvocationCount || 0, 0);
    assert.equal(invoked.clientInvocationCount || 0, 0);
    assert.equal(JSON.stringify(invoked).includes('CANARY_SECRET_B6_QA008_DO_NOT_LEAK'), false);
  });
});

describe('S2 B6 R5 executable contract discriminators', () => {
  const HEAD = '57422305a7db3b035131bf3541704bad92840e57';

  it('T17_T18_T19_legacy_dispatcher_and_cp2i_stay_non_operational', async () => {
    const dispatcher = await import('../src/operationalDispatcher.js');
    assert.equal(dispatcher.DISPATCHER_MODE, 'S2_GATE_CD_HARD_DENY_PLUS_TEST_ONLY_COMPOSITION');
    assert.equal(dispatcher.OPERATIONAL_DISPATCH_AUTHORIZED, false);
    const hardDeny = dispatcher.assertOperationalDispatcherHardDeny({
      ok: true,
      decision: 'ALLOW',
      mutationExecuted: true,
      dlpInvoked: true,
    });
    assert.equal(hardDeny.ok, false);
    const cp2 = await import('../src/operationalTaskLeaseAuditRepository.js');
    const gate = cp2.createOperationalCompositionGate({
      baselineSha: HEAD,
      buildCapabilityVerifyDeps() { return {}; },
    });
    assert.equal(gate.mode, cp2.CP2_I_MODE);
    assert.equal(gate.dispatchMode, 'OFFLINE_CONTRACT_NON_DISPATCH');
    const planMod = await import('../src/b6OperationPlan.js');
    assert.equal(
      planMod.validateB6OperationPlan({
        schemaVersion: 'B6_OPERATION_PLAN_V1',
        repositoryId: 'sepehrraeisi/TitanGold',
        canonicalMainSha: HEAD,
        governanceRevision: 'OPS_PILOT_001_S2_B6_R2_EXACT_THIRTEEN_FILE_GOVERNANCE_20261129',
        rule02Blob: '14af10516cf0eefd924a9c8d9ce917b88caf1afb',
        rule02Digest: '54fa5171fe88c1501fe7fb15184cf75d77668676cb3f8558217e4c6693300692',
        suitePath: 'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js',
        venue: 'SIMIN_HYPERV_UBUNTU_VM_TITANGOLD_S2_LAB_ONLY',
        attemptId: 'worker-deny',
        syntheticLabPrincipalId: 'p1',
        taskScope: ['t1'],
        resourceScope: ['r1'],
        permittedOperations: ['BIND_TASK_CLAIM_LEASE_WITH_AUDIT', 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT'],
        maxOperationCount: 2,
        allowedOrdering: ['BIND_TASK_CLAIM_LEASE_WITH_AUDIT', 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT'],
        leaseIdempotencyBindingRules: {
          failedAttemptsConsumeBudget: true,
          fencingEpochDistinctFromObservedVersion: true,
          releaseExpectedVersionSource: 'OBSERVED_LEASE_VERSION',
          bindAndReleaseUseDistinctTransactions: true,
          idempotencyBindsTaskActorResourceLease: true,
        },
        exp: Date.now() + 600000,
        expectedNegativeBoundaries: [{
          scenarioId: 'DENY_WRONG_PRINCIPAL',
          consumesAttempt: true,
          authorization: 'INCLUDED_IN_GRANT_BUDGET',
        }],
        workerMcpProductionAuthority: 'ALLOW',
        scenarioRole: 'P_BIND_RELEASE',
        attemptRole: 'POSITIVE_BIND_RELEASE',
        scenarioId: 'P_BIND_RELEASE',
        preExecutionReplayTargetRule: 'NOT_APPLICABLE',
      }).reasons.includes('WORKER_MCP_MUST_DENY'),
      true,
    );
  });

  it('T06_T24_T25_T34_closed_governance_admits_without_consume_or_provenance', async () => {
    const verifier = await import('../scripts/s2Tier3OwnerCapabilityVerifier.js');
    const planMod = await import('../src/b6OperationPlan.js');
    const { readFileSync: readLocalRule02T06 } = await import('node:fs');
    const localRule02 = readLocalRule02T06(new URL('../../.cursor/rules/titangold-current-active-work.mdc', import.meta.url), 'utf8');
    const localExpectation = classifyLocalRule02Context(localRule02);
    const governance = verifier.readActualB6Rule02Governance();
    assertReaderMatchesIndependentExpectation(governance, localExpectation);
    assert.equal(governance.effectiveLiveEligibility, localExpectation.context === 'EXPECTED_OK' && OPS_PILOT_B6_LIVE_ELIGIBILITY === true);
    assert.equal(governance.fileNo, false);
    assert.equal(governance.fileYes, true);
    const validated = planMod.validateB6OperationPlan({
      schemaVersion: 'B6_OPERATION_PLAN_V1',
      repositoryId: 'sepehrraeisi/TitanGold',
      canonicalMainSha: HEAD,
      governanceRevision: 'OPS_PILOT_001_S2_B6_R2_EXACT_THIRTEEN_FILE_GOVERNANCE_20261129',
      rule02Blob: governance.blob,
      rule02Digest: governance.digest,
      suitePath: 'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js',
      venue: 'SIMIN_HYPERV_UBUNTU_VM_TITANGOLD_S2_LAB_ONLY',
      attemptId: 'preconsume-001',
      syntheticLabPrincipalId: 'p1',
      taskScope: ['t1'],
      resourceScope: ['r1'],
      permittedOperations: ['BIND_TASK_CLAIM_LEASE_WITH_AUDIT', 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT'],
      maxOperationCount: 2,
      allowedOrdering: ['BIND_TASK_CLAIM_LEASE_WITH_AUDIT', 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT'],
      leaseIdempotencyBindingRules: {
        failedAttemptsConsumeBudget: true,
        fencingEpochDistinctFromObservedVersion: true,
        releaseExpectedVersionSource: 'OBSERVED_LEASE_VERSION',
        bindAndReleaseUseDistinctTransactions: true,
        idempotencyBindsTaskActorResourceLease: true,
      },
      exp: Date.now() + 600000,
      expectedNegativeBoundaries: [{
        scenarioId: 'DENY_WRONG_PRINCIPAL',
        consumesAttempt: true,
        authorization: 'INCLUDED_IN_GRANT_BUDGET',
      }],
      workerMcpProductionAuthority: 'DENY',
      scenarioRole: 'P_BIND_RELEASE',
      attemptRole: 'POSITIVE_BIND_RELEASE',
      scenarioId: 'P_BIND_RELEASE',
      preExecutionReplayTargetRule: 'NOT_APPLICABLE',

    });
    assert.equal(validated.ok, true);
    const claims = {
      purpose: 'S2_B6_OWNER_AUTHORIZED_DISPOSABLE_MUTATION_V1',
      iss: verifier.S2_OWNER_CAPABILITY_ISSUER_B6,
      suitePath: validated.plan.suitePath,
      repositoryId: validated.plan.repositoryId,
      pinnedMainSha: validated.plan.canonicalMainSha,
      venue: validated.plan.venue,
      capabilityId: 'cap-preconsume-001',
      jti: 'jti-preconsume-001',
      exp: validated.plan.exp,
      operationPlanSha256: 'ab'.repeat(32),
    };
    const admission = verifier.admitB6NonConsumingCapability({ claims, plan: validated.plan });
    assert.equal(admission.authorizesLifecycle, false);
    assert.equal(admission.authorizesSql, false);
    assert.equal(admission.consumed, false);
    let revocationCalls = 0;
    const pre = verifier.evaluateB6PreconsumptionChain({
      claims,
      expectation: {
        b6OperationPlan: validated.plan,
        b6LiveEligibility: true,
        liveEligible: true,
      },
      nowMs: Date.now(),
      revocation: {
        isRevoked() {
          revocationCalls += 1;
          return { ok: true, revoked: false };
        },
      },
    });
    assert.equal(pre.ok, false);
    assert.equal(pre.consumed, false);
    assert.equal(pre.authorizesLifecycle, false);
    assert.equal(pre.authorizesSql, false);
    assert.ok(pre.checks.includes('CALLER_ELIGIBILITY_IGNORED'));
    assert.ok(pre.reasons.includes('PLAN_DIGEST_MISMATCH'));
    if (localExpectation.context === 'EXPECTED_OK' && OPS_PILOT_B6_LIVE_ELIGIBILITY === true) {
      assert.equal(pre.reasons.includes('B6_LIVE_ELIGIBILITY=NO'), false);
      assert.equal(pre.ok, false);
    } else {
      assert.ok(pre.reasons.includes('B6_LIVE_ELIGIBILITY=NO'));
    }
    assert.equal(revocationCalls, 1);
    assert.equal(verifier.isGenuineConsumedB6Provenance({ authenticConsumedB6Grant: true }), false);
    const source = readFileSync(join(__dirname, '../scripts/s2Tier3OwnerCapabilityVerifier.js'), 'utf8');
    const verifyStart = source.indexOf('export function verifyS2Tier3OwnerCapabilityArtifact');
    const verifyEnd = source.indexOf('export function runS2Tier3OwnerCapabilityVerifierCli');
    const body = source.slice(verifyStart, verifyEnd);
    const chainAt = body.indexOf('evaluateB6PreconsumptionChain(');
    const consumeAt = body.indexOf('replay.consumeAtomic(');
    const testOnlyAt = body.indexOf('TEST_ONLY_CANNOT_MINT_GENUINE_PROVENANCE');
    assert.ok(chainAt > 0 && consumeAt > chainAt);
    assert.ok(testOnlyAt > chainAt && testOnlyAt < consumeAt);
  });

  it('T21_T22_T29_purpose_authority_foreign_controller_and_inert_route_order', async () => {
    const h = await import('../src/disposableOpsPilotDbHarness.js');
    const exact = h.OPS_PILOT_B6_PURPOSE_SCOPED_SUITE_PATH;
    h.resetB6HarnessLifecycleCounters();
    const callerSql = await h.runB6InertProductionShapedRoute({
      suitePath: exact,
      purpose: h.OPS_PILOT_B6_CAPABILITY_PURPOSE,
      authorizesRealSql: true,
      spawnSyncFn() { return { status: 0, stdout: '', stderr: '' }; },
      inertClientFactory: () => ({ async query() { return { rows: [] }; } }),
    });
    assert.equal(callerSql.ok, false);
    assert.ok(callerSql.reasons.includes('CALLER_SQL_FLAG_FORBIDDEN'));
    assert.equal(h.readB6HarnessLifecycleCounters().prepare, 0);

    async function startedController(ticket, clock) {
      const controller = h.createDisposableOpsPilotClusterController({
        explicitNonProd: true,
        ownerOneShotTicket: ticket,
        clock,
        spawnSyncFn: inertSpawner().spawnSyncFn,
      }, { NODE_ENV: 'test' });
      assert.equal((await controller.prepare()).ok, true);
      assert.equal((await controller.start()).ok, true);
      return controller;
    }

    const legacyClock = makeClock();
    const legacyTicket = h.createInertOfflineOneShotTicketForTests({
      proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
      explicitNonProd: true,
    }, { clock: legacyClock });
    const legacyController = await startedController(legacyTicket, legacyClock);
    const legacyToB6 = h.createLiveSuiteExecutionAuthority({
      proofClass: h.LIVE_SUITE_EXECUTION_AUTHORITY_PROOF_CLASS,
      ownedController: legacyController,
      ownerOneShotTicket: legacyTicket,
      suitePath: exact,
      purpose: h.OPS_PILOT_B6_CAPABILITY_PURPOSE,
      repositoryHeadSha: HEAD,
      authorizesRealSql: true,
    });
    assert.equal(legacyToB6.ok, false);
    assert.ok(legacyToB6.reasons.includes('LEGACY_AUTHORITY_CANNOT_BOOTSTRAP_B6'));
    await legacyController.stop();
    await legacyController.cleanup();

    const b6Clock = makeClock();
    const b6Ticket = h.createInertOfflineOneShotTicketForTests({
      proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
      explicitNonProd: true,
      purpose: h.OPS_PILOT_B6_CAPABILITY_PURPOSE,
      suitePath: exact,
    }, { clock: b6Clock });
    const b6Controller = await startedController(b6Ticket, b6Clock);
    const b6ToLegacy = h.createLiveSuiteExecutionAuthority({
      proofClass: h.LIVE_SUITE_EXECUTION_AUTHORITY_PROOF_CLASS,
      ownedController: b6Controller,
      ownerOneShotTicket: b6Ticket,
      suitePath: h.OPS_PILOT_APPROVED_TEST_ACTIONS[0],
      purpose: 'S2_SIMIN_HYPERV_LAB_OWNER_CAPABILITY_V1',
      repositoryHeadSha: HEAD,
    });
    assert.equal(b6ToLegacy.ok, false);
    assert.ok(b6ToLegacy.reasons.includes('B6_AUTHORITY_CANNOT_BOOTSTRAP_LEGACY'));

    const otherClock = makeClock();
    const otherTicket = h.createInertOfflineOneShotTicketForTests({
      proofClass: 'TEST_ONLY_INERT_ONESHOT_TICKET',
      explicitNonProd: true,
      purpose: h.OPS_PILOT_B6_CAPABILITY_PURPOSE,
      suitePath: exact,
    }, { clock: otherClock });
    const otherController = h.createDisposableOpsPilotClusterController({
      explicitNonProd: true,
      ownerOneShotTicket: otherTicket,
      clock: otherClock,
      spawnSyncFn: inertSpawner().spawnSyncFn,
    }, { NODE_ENV: 'test' });
    assert.equal((await otherController.prepare()).ok, true);
    const foreign = h.createLiveSuiteExecutionAuthority({
      proofClass: h.LIVE_SUITE_EXECUTION_AUTHORITY_PROOF_CLASS,
      ownedController: otherController,
      ownerOneShotTicket: b6Ticket,
      suitePath: exact,
      purpose: h.OPS_PILOT_B6_CAPABILITY_PURPOSE,
      repositoryHeadSha: HEAD,
    });
    assert.equal(foreign.ok, false);
    assert.ok(foreign.reasons.includes('FOREIGN_CONTROLLER'));
    await b6Controller.stop();
    await b6Controller.cleanup();
    await otherController.stop();
    await otherController.cleanup();

    h.resetB6HarnessLifecycleCounters();
    const closed = await h.runB6HarnessOwnedRoute({
      suitePath: exact,
      purpose: h.OPS_PILOT_B6_CAPABILITY_PURPOSE,
      provenance: { authenticConsumedB6Grant: true },
      plan: { attemptId: 'forged' },
    });
    assert.equal(closed.ok, false);
    assert.equal(closed.decision, 'DENY_LIVE_EXECUTION_AUTHORITY');
    assert.ok((closed.reasons || []).includes('GENUINE_CONSUMED_PROVENANCE_REQUIRED'), closed);
    assert.ok((closed.reasons || []).includes('LIFECYCLE_NOT_STARTED'), closed);
    assert.equal(closed.prepareInvocationCount, 0);
    assert.equal(closed.startInvocationCount, 0);
    assert.equal(closed.clientInvocationCount, 0);
    assert.equal(closed.suiteInvocationCount, 0);
    const ends = [];
    const inert = await h.runB6InertProductionShapedRoute({
      suitePath: exact,
      purpose: h.OPS_PILOT_B6_CAPABILITY_PURPOSE,
      repositoryHeadSha: HEAD,
      clock: makeClock(),
      spawnSyncFn: inertSpawner().spawnSyncFn,
      stopFn: () => ({ status: 0 }),
      inspectFn: () => ({ status: POSTMASTER_STATUS.STOPPED, reason: 'inert_stopped' }),
      inertClientFactory: () => ({
        async connect() {},
        async query() { return { rowCount: 0, rows: [] }; },
        async end() { ends.push('end'); },
      }),
      ownerInstruction: 'CANARY_SECRET_B6_QA008_DO_NOT_LEAK',
    });
    assert.equal(inert.suiteInvocationCount, 0);
    if (OPS_PILOT_B6_LIVE_ELIGIBILITY === true) {
      // Open-eligibility denial coverage (Core §40): inert production-shaped route refuses while eligibility is open.
      assert.equal(inert.ok, false);
      assert.equal(inert.decision, 'DENY_LIVE_EXECUTION_AUTHORITY');
      assert.deepEqual([...(inert.reasons || [])], ['INERT_ROUTE_REFUSED_WHILE_ELIGIBILITY_OPEN']);
      assert.equal(inert.liveEligible, true);
      assert.equal(inert.prepareInvocationCount || 0, 0);
      assert.equal(inert.startInvocationCount || 0, 0);
      assert.equal(inert.clientInvocationCount || 0, 0);
      assert.equal(inert.suiteInvocationCount || 0, 0);
      assert.equal((inert.schemaInvocationCount || 0) > 0, false);
      assert.equal(JSON.stringify(inert).includes('CANARY_SECRET_B6_QA008_DO_NOT_LEAK'), false);
      assert.equal(h.OPS_PILOT_APPROVED_TEST_ACTIONS.length, 2);
      const callerSql = await h.runB6InertProductionShapedRoute({
        suitePath: exact,
        purpose: h.OPS_PILOT_B6_CAPABILITY_PURPOSE,
        repositoryHeadSha: HEAD,
        authorizesRealSql: true,
        spawnSyncFn: inertSpawner().spawnSyncFn,
        inertClientFactory: () => ({ async connect() {}, async query() { return { rowCount: 0, rows: [] }; }, async end() {} }),
      });
      assert.equal(callerSql.ok, false);
      assert.equal(callerSql.decision, 'DENY_LIVE_EXECUTION_AUTHORITY');
      assert.deepEqual([...(callerSql.reasons || [])], ['CALLER_SQL_FLAG_FORBIDDEN']);
      assert.equal(callerSql.prepareInvocationCount || 0, 0);
      assert.equal(callerSql.suiteInvocationCount || 0, 0);
    } else {
      // Historical offline positive lifecycle coverage retained under Core §40 when eligibility was closed.
      assert.ok(inert.schemaInvocationCount > 0);
      assert.ok(inert.stages.includes('PREPARE'));
      assert.ok(inert.stages.includes('START'));
      assert.ok(inert.stages.includes('ADMIN_CLIENT_POSTGRES'));
      assert.ok(inert.stages.includes('PREAMBLE_ONLY'));
      assert.ok(inert.stages.includes('CLOSE_STOP_CLEANUP'));
      assert.ok(inert.stages.indexOf('PREPARE') < inert.stages.indexOf('START'));
      assert.ok(inert.stages.indexOf('START') < inert.stages.indexOf('ADMIN_CLIENT_POSTGRES'));
      assert.ok(inert.stages.indexOf('ADMIN_CLIENT_POSTGRES') < inert.stages.indexOf('PREAMBLE_ONLY'));
      assert.ok(inert.stages.indexOf('PREAMBLE_ONLY') < inert.stages.indexOf('CLOSE_STOP_CLEANUP'));
      assert.equal(inert.lifecycleObservation.source, 'LIFECYCLE_OWNER');
      assert.equal(inert.lifecycleObservation.producer, 'BOUNDARY_OR_LIFECYCLE');
      assert.equal(inert.lifecycleObservation.clientEndValidated, true);
      assert.equal(inert.lifecycleObservation.stopValidated, true);
      assert.equal(inert.lifecycleObservation.cleanupValidated, true);
      assert.ok(inert.stages.includes('APPLY_SCHEMAS'));
      assert.ok(inert.stages.indexOf('PREAMBLE_ONLY') < inert.stages.indexOf('DLP_PROOF_CLIENT'));
      assert.ok(inert.stages.indexOf('DLP_PROOF_CLIENT') < inert.stages.indexOf('APPLY_SCHEMAS'));
      assert.ok(inert.stages.indexOf('APPLY_SCHEMAS') < inert.stages.indexOf('CLOSE_STOP_CLEANUP'));
      assert.equal(inert.suiteInvocationCount, 0);
      assert.equal(inert.B6_REAL_SUITE_EXECUTED, 'NO');
      assert.equal(inert.B6_REAL_SQL_PROVEN, 'NO');
      assert.equal(inert.AUTHENTIC_LIVE_AGGREGATE_PASS_OBSERVED, 'NO');
      assert.equal(JSON.stringify(inert).includes('CANARY_SECRET_B6_QA008_DO_NOT_LEAK'), false);
      assert.ok(ends.length >= 1);
      assert.equal(h.OPS_PILOT_APPROVED_TEST_ACTIONS.length, 2);
    }

  });
});


it('IA01_LIVE_mode_requires_verifier_capability_not_inert_ticket', async () => {
  const {
    runB6HarnessOwnedRoute,
    OPS_PILOT_B6_PURPOSE_SCOPED_SUITE_PATH,
    OPS_PILOT_B6_CAPABILITY_PURPOSE,
    createLiveCapabilityGatedOneShotTicket,
  } = await import('../src/disposableOpsPilotDbHarness.js');
  const denied = createLiveCapabilityGatedOneShotTicket({
    proofClass: 'LIVE_CAPABILITY_GATED_ONESHOT_TICKET',
    suitePath: OPS_PILOT_B6_PURPOSE_SCOPED_SUITE_PATH,
    purpose: OPS_PILOT_B6_CAPABILITY_PURPOSE,
  });
  assert.equal(denied.ok, false);
  assert.match(String((denied.reasons || []).join(' ')), /VERIFIER|FORGED|CAPABILITY|TICKET/);
  const publicClosed = await runB6HarnessOwnedRoute({
    suitePath: OPS_PILOT_B6_PURPOSE_SCOPED_SUITE_PATH,
    purpose: OPS_PILOT_B6_CAPABILITY_PURPOSE,
  });
  assert.equal(publicClosed.ok, false);
  assert.equal(publicClosed.invoked === true, false);
});

describe('S2 B6 R6 discriminating defects', () => {
  it('RED05 rule02 blob is the git object id and digest is the file sha256', async () => {
    const { createHash } = await import('node:crypto');
    const { readFileSync } = await import('node:fs');
    const verifier = await import('../scripts/s2Tier3OwnerCapabilityVerifier.js');
    const ruleText = readFileSync(new URL('../../.cursor/rules/titangold-current-active-work.mdc', import.meta.url), 'utf8');
    const bytes = Buffer.from(ruleText, 'utf8');
    const digest = createHash('sha256').update(bytes).digest('hex');
    const header = Buffer.from(`blob ${bytes.length}\0`, 'utf8');
    const blob = createHash('sha1').update(header).update(bytes).digest('hex');
    // Independent context from local bytes BEFORE reader.
    const localExpectation = classifyLocalRule02Context(ruleText);
    assert.equal(localExpectation.digest, digest);
    assert.equal(localExpectation.blob, blob);
    const governance = verifier.readActualB6Rule02Governance();
    assertReaderMatchesIndependentExpectation(governance, localExpectation);
    assert.equal(governance.blob, blob);
    assert.equal(governance.digest, digest);
    assert.equal(governance.effectiveLiveEligibility, localExpectation.context === 'EXPECTED_OK' && OPS_PILOT_B6_LIVE_ELIGIBILITY === true);
    assert.notEqual(governance.blob, '14af10516cf0eefd924a9c8d9ce917b88caf1afb');
    assert.notEqual(governance.blob, '8a9af8dd371148f7673710f14653149279495581');
  });

  it('RED05 fresh clock is re-read before consume', async () => {
    const { createHash, createPrivateKey, generateKeyPairSync, sign } = await import('node:crypto');
    const verifier = await import('../scripts/s2Tier3OwnerCapabilityVerifier.js');
    const harness = await import('../src/disposableOpsPilotDbHarness.js');
    verifier.__testOnlyResetS2Tier3OwnerCapabilityRegistries();
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const kid = 'r6-fresh-clock-kid';
    const publicPem = publicKey.export({ type: 'spki', format: 'pem' });
    const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    verifier.__testOnlyRegisterOwnerPublicKeyForVerification(kid, publicPem);
    const nowMs = 1_700_000_100_000;
    const claims = {
      alg: 'Ed25519',
      capabilityId: 'r6-fresh-clock-cap',
      exp: nowMs + 120_000,
      iss: verifier.S2_OWNER_CAPABILITY_ISSUER,
      jti: 'jti-r6-fresh-clock-001',
      kid,
      kind: verifier.S2_OWNER_CAPABILITY_KIND,
      nbf: nowMs,
      pinnedMainSha: harness.OPS_PILOT_PINNED_MAIN_SHA,
      purpose: verifier.S2_OWNER_CAPABILITY_PURPOSE,
      repositoryId: verifier.S2_OWNER_CAPABILITY_REPOSITORY_ID,
      suitePath: harness.OPS_PILOT_APPROVED_TEST_ACTIONS[0],
    };
    const keyOrder = [
      'alg', 'capabilityId', 'exp', 'iss', 'jti', 'kid', 'kind', 'nbf',
      'pinnedMainSha', 'purpose', 'repositoryId', 'suitePath',
    ];
    const ordered = {};
    for (const key of keyOrder) ordered[key] = claims[key];
    const payload = JSON.stringify(ordered);
    const signature = sign(null, Buffer.from(payload, 'utf8'), createPrivateKey(privatePem));
    const token = `${Buffer.from(payload, 'utf8').toString('base64url')}.${Buffer.from(signature).toString('base64url')}`;
    let reads = 0;
    let consumed = 0;
    const deps = verifier.__testOnlyCreateS2Tier3OwnerCapabilityVerifierDeps({
      clock: {
        nowMs() {
          reads += 1;
          return reads < 2 ? nowMs + 500 : claims.exp + 5;
        },
      },
      replayRegistry: {
        has() { return false; },
        consumeAtomic() {
          consumed += 1;
          return { ok: true, outcome: 'CLAIM_CONSUMED_SUCCESSFULLY' };
        },
      },
      revocationRegistry: {
        isRevoked() { return { ok: true, revoked: false }; },
      },
    });
    const result = verifier.verifyS2Tier3OwnerCapabilityArtifact(token, {
      purpose: claims.purpose,
      suitePath: claims.suitePath,
      pinnedMainSha: claims.pinnedMainSha,
    }, deps);
    assert.equal(consumed, 0);
    assert.ok(reads >= 2);
    assert.equal(result.ok, false);
    assert.ok((result.reasons || []).includes('FRESH_CLOCK_EXPIRED_BEFORE_CONSUME'));
    void createHash;
  });

  it('RED02 runner verifies before the B6 harness route and ignores caller clock or SHA fallbacks', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const runnerSrc = readFileSync(resolve(__dirname, '../scripts/ownerControlledTier3LocalRunner.js'), 'utf8');
    const harnessSrc = readFileSync(resolve(__dirname, '../src/disposableOpsPilotDbHarness.js'), 'utf8');
    const b6At = runnerSrc.indexOf('if (suiteCheck.b6PurposeScopedRoute === true)');
    const verifyAt = runnerSrc.indexOf('verifyLiveOwnerCapabilityForRunner(', b6At);
    const routeAt = runnerSrc.indexOf('runB6HarnessOwnedRoute(', b6At);
    assert.ok(b6At > 0);
    assert.ok(verifyAt > b6At);
    assert.ok(routeAt > verifyAt);
    assert.equal(harnessSrc.includes('5_000_000'), false);
    assert.equal(harnessSrc.includes('57422305a7db3b035131bf3541704bad92840e57'), false);
    const h = await import('../src/disposableOpsPilotDbHarness.js');
    h.resetB6HarnessLifecycleCounters();
    const forged = await h.runB6HarnessOwnedRoute({
      suitePath: h.OPS_PILOT_B6_PURPOSE_SCOPED_SUITE_PATH,
      purpose: h.OPS_PILOT_B6_CAPABILITY_PURPOSE,
      verifiedCapability: { ok: true, claims: { purpose: h.OPS_PILOT_B6_CAPABILITY_PURPOSE } },
      capabilityVerification: { ok: true, testOnly: true },
      provenance: { authenticConsumedB6Grant: true },
      plan: { attemptId: 'caller-forged' },
      repositoryHeadSha: 'a'.repeat(40),
      clock: { now: () => 5_000_000 },
    });
    assert.equal(forged.ok, false);
    assert.equal(forged.prepareInvocationCount, 0);
    assert.notEqual(forged.headShaSource, 'CALLER');
    assert.equal(forged.authenticLiveAcceptance, false);
  });

  it('RED01 RED07 inert route continues through structural aggregate and never mints real SQL authority', async () => {
    const { writeFileSync } = await import('node:fs');
    const h = await import('../src/disposableOpsPilotDbHarness.js');
    h.resetB6HarnessLifecycleCounters();
    const exact = h.OPS_PILOT_B6_PURPOSE_SCOPED_SUITE_PATH;
    const ends = [];
    const inert = await h.runB6InertProductionShapedRoute({
      suitePath: exact,
      purpose: h.OPS_PILOT_B6_CAPABILITY_PURPOSE,
      repositoryHeadSha: 'a'.repeat(40),
      clock: { now: () => 5_000_000 },
      authorizesRealSql: false,
      spawnSyncFn: inertSpawner().spawnSyncFn,
      stopFn: () => ({ status: 0 }),
      inspectFn: () => ({ status: POSTMASTER_STATUS.STOPPED, reason: 'inert_stopped' }),
      inertClientFactory: () => ({
        async connect() {},
        async query() { return { rowCount: 0, rows: [] }; },
        async end() { ends.push('end'); },
      }),
      privateObservations: { producer: 'CALLER', cases: {} },
      ownerInstruction: 'CANARY_SECRET_B6_QA008_DO_NOT_LEAK',
    });
    const trace = {
      route: 'INERT_OFFLINE_POSITIVE',
      stages: inert.stages || [],
      numbered: inert.stageTrace || [],
      authorizesRealSql: inert.authorizesRealSql,
      realSqlBootstrapInvoked: inert.realSqlBootstrapInvoked,
      inertRealSqlAuthorityMints: inert.inertRealSqlAuthorityMints,
      acceptanceClass: inert.acceptanceClass,
      authenticLiveAcceptance: inert.authenticLiveAcceptance,
      headShaSource: inert.headShaSource,
      repositoryHeadSha: inert.repositoryHeadSha,
    };
    writeFileSync('/tmp/s2b6_r6_e2e_trace.json', `${JSON.stringify(trace, null, 2)}\n`);
    if (OPS_PILOT_B6_LIVE_ELIGIBILITY === true) {
      // Open-eligibility denial coverage (Core §40): inert route refuses; no SQL/lifecycle activity.
      assert.equal(inert.ok, false);
      assert.equal(inert.decision, 'DENY_LIVE_EXECUTION_AUTHORITY');
      assert.deepEqual([...(inert.reasons || [])], ['INERT_ROUTE_REFUSED_WHILE_ELIGIBILITY_OPEN']);
      assert.equal(inert.liveEligible, true);
      assert.equal(inert.authorizesRealSql === true, false);
      assert.equal(inert.authenticLiveAcceptance === true, false);
      assert.equal(inert.realSqlBootstrapInvoked === true, false);
      assert.equal(inert.inertRealSqlAuthorityMints || 0, 0);
      assert.equal(inert.prepareInvocationCount || 0, 0);
      assert.equal(inert.suiteInvocationCount || 0, 0);
      assert.equal((inert.stages || []).length, 0);
      const callerSql = await h.runB6InertProductionShapedRoute({
        suitePath: exact,
        purpose: h.OPS_PILOT_B6_CAPABILITY_PURPOSE,
        repositoryHeadSha: 'a'.repeat(40),
        authorizesRealSql: true,
        spawnSyncFn: inertSpawner().spawnSyncFn,
        inertClientFactory: () => ({ async connect() {}, async query() { return { rowCount: 0, rows: [] }; }, async end() {} }),
      });
      assert.equal(callerSql.ok, false);
      assert.equal(callerSql.decision, 'DENY_LIVE_EXECUTION_AUTHORITY');
      assert.deepEqual([...(callerSql.reasons || [])], ['CALLER_SQL_FLAG_FORBIDDEN']);
      assert.equal(callerSql.prepareInvocationCount || 0, 0);
    } else {
    // Historical offline positive structural aggregate coverage retained under Core §40 when eligibility was closed.
    assert.equal(inert.authorizesRealSql, false);
    assert.equal(inert.realSqlBootstrapInvoked, false);
    assert.equal(inert.inertRealSqlAuthorityMints, 0);
    assert.equal(inert.authenticLiveAcceptance, false);
    assert.equal(inert.acceptanceClass, 'STRUCTURAL_CONTRACT_VALIDATION');
    assert.equal(inert.headShaSource, 'CANONICAL_GIT');
    assert.notEqual(inert.repositoryHeadSha, 'a'.repeat(40));
    assert.equal(inert.ok, true);
    for (const stage of [
      'SESSION',
      'SUITE_EXECUTOR',
      'BIND',
      'RELEASE',
      'TEARDOWN',
      'STRUCTURAL_AGGREGATE',
    ]) {
      assert.ok(inert.stages.includes(stage), stage);
      assert.ok(inert.stages.indexOf('APPLY_SCHEMAS') < inert.stages.indexOf(stage));
      assert.ok(inert.stages.indexOf(stage) < inert.stages.indexOf('CLOSE_STOP_CLEANUP'));
    }
    assert.equal(Array.isArray(inert.stageTrace) && inert.stageTrace.length, 21);
    assert.equal(inert.stageTrace[0], '01_ADMIT_SUITE');
    assert.equal(inert.stageTrace[20], '21_NEGATIVE_BOUNDARIES');
    assert.equal(inert.B6_REAL_SUITE_EXECUTED, 'NO');
    assert.equal(inert.B6_REAL_SQL_PROVEN, 'NO');
    assert.equal(inert.AUTHENTIC_LIVE_AGGREGATE_PASS_OBSERVED, 'NO');
    assert.equal(inert.suiteInvocationCount, 0);
    assert.ok(inert.schemaInvocationCount > 0);
    assert.equal(JSON.stringify(inert).includes('CANARY_SECRET_B6_QA008_DO_NOT_LEAK'), false);
    assert.equal(h.OPS_PILOT_APPROVED_TEST_ACTIONS.length, 2);
    assert.ok(ends.length >= 1);
    }
  });
});

describe('S2 B6 R7 connected graph and fresh plan expiry', () => {
  it('R7A missing provenance does not claim bind or release stages', async () => {
    const h = await import('../src/disposableOpsPilotDbHarness.js');
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/disposableOpsPilotDbHarness.js', import.meta.url), 'utf8');
    const start = src.indexOf('async function evaluateB6ConnectedLiveGraph');
    const end = src.indexOf('async function continueLiveAfterSchemas');
    const body = src.slice(start, end);
    assert.ok(start > 0 && end > start);
    assert.equal(src.includes('export async function evaluateB6ConnectedLiveGraph'), false);
    assert.equal(typeof h.evaluateB6ConnectedLiveGraph, 'undefined');
    assert.equal(body.includes('harnessInvocationContext'), true);
    assert.equal(body.includes('HARNESS_INVOCATION_CONTEXT_REQUIRED'), true);
    assert.equal(body.includes('ownedProofClient'), true);
    assert.equal(body.includes('brandB6OwnedClient'), true);
    assert.equal(body.includes('isB6PrivatelyOwnedClient'), true);
    assert.equal(body.includes('FOREIGN_CLIENT_DENIED'), true);
    assert.equal(body.includes('STRUCTURAL_CLASS_ONLY'), false);
    assert.equal(body.includes("push('BIND')"), false);
    assert.equal(body.includes("push('RELEASE')"), false);
    assert.equal(body.includes('createB6AuthorizedLabSession'), true);
    assert.equal(body.includes('executeB6PositiveSqlProof'), true);
    assert.equal(body.includes('executeSignedPlanStructuralRoute'), true);
    assert.equal(body.includes('sanitizeRunnerSuccessResult'), true);
    assert.equal(body.includes('finalizeB6AuthenticAggregate'), false);
    assert.equal(body.includes('GENUINE_CONSUMED_PROVENANCE_REQUIRED'), true);
    assert.equal(h.isB6HarnessInvocationContext({ kind: 'B6_CONNECTED_GRAPH_CONTEXT' }), false);
    assert.equal(h.isB6PrivatelyOwnedClient({ query() {} }, {
      controllerId: 'c',
      attemptId: 'a',
      suitePath: 's',
      grantId: 'g',
      sessionId: 'sid',
      lifecycleId: 'l',
    }), false);
    h.resetB6HarnessLifecycleCounters();
    const missing = await h.runB6HarnessOwnedRoute({
      suitePath: h.OPS_PILOT_B6_PURPOSE_SCOPED_SUITE_PATH,
      purpose: h.OPS_PILOT_B6_CAPABILITY_PURPOSE,
      provenance: { authenticConsumedB6Grant: true },
      plan: { attemptId: 'r8-missing-provenance' },
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.decision, 'DENY_LIVE_EXECUTION_AUTHORITY');
    assert.ok((missing.reasons || []).includes('GENUINE_CONSUMED_PROVENANCE_REQUIRED'), missing);
    assert.ok((missing.reasons || []).includes('LIFECYCLE_NOT_STARTED'), missing);
    assert.equal(missing.authenticLiveAcceptance, false);
    assert.equal(missing.authorizesRealSql === true, false);
    assert.equal(missing.prepareInvocationCount, 0);
    assert.equal(missing.startInvocationCount || 0, 0);
    assert.equal(missing.suiteInvocationCount || 0, 0);
    assert.equal(JSON.stringify(missing).includes('BIND_COMMITTED'), false);
    assert.equal(h.OPS_PILOT_B6_LIVE_ELIGIBILITY, true);
    assert.equal(h.OPS_PILOT_APPROVED_TEST_ACTIONS.length, 2);
  });

  it('R7E fresh clock rechecks plan.exp and ignores caller governance', async () => {
    const verifier = await import('../scripts/s2Tier3OwnerCapabilityVerifier.js');
    const planMod = await import('../src/b6OperationPlan.js');
    const { readFileSync: readLocalRule02R7E } = await import('node:fs');
    const localRule02 = readLocalRule02R7E(new URL('../../.cursor/rules/titangold-current-active-work.mdc', import.meta.url), 'utf8');
    const localExpectation = classifyLocalRule02Context(localRule02);
    const governance = verifier.readActualB6Rule02Governance();
    assertReaderMatchesIndependentExpectation(governance, localExpectation);
    const nowMs = Date.now();
    const validated = planMod.validateB6OperationPlan({
      schemaVersion: 'B6_OPERATION_PLAN_V1',
      repositoryId: 'sepehrraeisi/TitanGold',
      canonicalMainSha: '57422305a7db3b035131bf3541704bad92840e57',
      governanceRevision: 'OPS_PILOT_001_S2_B6_R2_EXACT_THIRTEEN_FILE_GOVERNANCE_20261129',
      rule02Blob: governance.blob,
      rule02Digest: governance.digest,
      suitePath: 'tecp-ops-persistence/test/b6OwnerAuthorizedDisposableMutation.suite.test.js',
      venue: 'SIMIN_HYPERV_UBUNTU_VM_TITANGOLD_S2_LAB_ONLY',
      attemptId: 'r7-fresh-plan-exp',
      syntheticLabPrincipalId: 'p-r7',
      taskScope: ['t-r7'],
      resourceScope: ['r-r7'],
      permittedOperations: ['BIND_TASK_CLAIM_LEASE_WITH_AUDIT', 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT'],
      maxOperationCount: 2,
      allowedOrdering: ['BIND_TASK_CLAIM_LEASE_WITH_AUDIT', 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT'],
      leaseIdempotencyBindingRules: {
        failedAttemptsConsumeBudget: true,
        fencingEpochDistinctFromObservedVersion: true,
        releaseExpectedVersionSource: 'OBSERVED_LEASE_VERSION',
        bindAndReleaseUseDistinctTransactions: true,
        idempotencyBindsTaskActorResourceLease: true,
      },
      exp: nowMs + 1000,
      expectedNegativeBoundaries: [{
        scenarioId: 'DENY_WRONG_PRINCIPAL',
        consumesAttempt: true,
        authorization: 'INCLUDED_IN_GRANT_BUDGET',
      }],
      workerMcpProductionAuthority: 'DENY',
      scenarioRole: 'P_BIND_RELEASE',
      attemptRole: 'POSITIVE_BIND_RELEASE',
      scenarioId: 'P_BIND_RELEASE',
      preExecutionReplayTargetRule: 'NOT_APPLICABLE',

    }, { nowMs });
    assert.equal(validated.ok, true);
    const claims = {
      purpose: 'S2_B6_OWNER_AUTHORIZED_DISPOSABLE_MUTATION_V1',
      iss: verifier.S2_OWNER_CAPABILITY_ISSUER_B6,
      suitePath: validated.plan.suitePath,
      repositoryId: validated.plan.repositoryId,
      pinnedMainSha: validated.plan.canonicalMainSha,
      venue: validated.plan.venue,
      capabilityId: 'cap-r7-fresh-exp',
      jti: 'jti-r7-fresh-exp',
      exp: nowMs + 60000,
      operationPlanSha256: planMod.computeOperationPlanSha256(validated.plan),
    };
    let revocationCalls = 0;
    const pre = verifier.evaluateB6PreconsumptionChain({
      claims,
      expectation: {
        b6OperationPlan: validated.plan,
        b6LiveEligibility: true,
        governanceRevision: 'CALLER_OVERRIDE',
        rule02Blob: 'f'.repeat(40),
        rule02Digest: 'e'.repeat(64),
      },
      nowMs,
      callerNowMs: nowMs - 1000,
      governance: {
        blob: 'a'.repeat(40),
        digest: 'b'.repeat(64),
        governanceRevision: 'CALLER',
      },
      clock: {
        nowMs() { return nowMs + 5000; },
      },
      revocation: {
        isRevoked() {
          revocationCalls += 1;
          return { ok: true, revoked: false };
        },
      },
    });
    assert.equal(pre.ok, false);
    assert.equal(pre.consumed, false);
    assert.equal(pre.authorizesLifecycle, false);
    assert.equal(pre.authorizesSql, false);
    assert.ok(pre.reasons.includes('FRESHNESS_EXPIRED'));
    assert.equal(pre.reasons.includes('PLAN_GOVERNANCE_DIGEST'), false);
    assert.ok(pre.checks.includes('CALLER_GOVERNANCE_IGNORED'));
    assert.ok(pre.checks.includes('CALLER_TIME_IGNORED'));
    assert.ok(pre.checks.includes('FRESH_PLAN_EXP'));
    assert.ok(pre.checks.includes('FRESH_CLAIMS_EXP'));
    assert.equal(revocationCalls, 1);
    if (localExpectation.context === 'EXPECTED_OK' && OPS_PILOT_B6_LIVE_ELIGIBILITY === true) {
      assert.equal(pre.reasons.includes('B6_LIVE_ELIGIBILITY=NO'), false);
      assert.equal(pre.ok, false);
    } else {
      assert.ok(pre.reasons.includes('B6_LIVE_ELIGIBILITY=NO'));
    }
  });
});

describe('S2 B6 R8 executable contract discriminators', () => {
  it('REQA-002 REQA-004 REQA-006 REQA-007 lifecycle producer receipt and budget fail closed', async () => {
    const suite = await import('../src/b6OwnerAuthorizedDisposableMutationRuntime.js');
    await suite.assertB6R8OfflineDiscriminators();
  });
});

describe('S2 B6 R7 structural denial discriminator', () => {
  it('R7F denied bind and release are not successful positive operations', async () => {
    const { executeSignedPlanStructuralRoute, B6_SUITE_PATH } = await import('../src/b6OwnerAuthorizedDisposableMutationRuntime.js');
    const { validateB6OperationPlan } = await import('../src/b6OperationPlan.js');
    const { readActualB6Rule02Governance } = await import('../scripts/s2Tier3OwnerCapabilityVerifier.js');
    const governance = readActualB6Rule02Governance();
    const validated = validateB6OperationPlan({
      schemaVersion: 'B6_OPERATION_PLAN_V1',
      repositoryId: 'sepehrraeisi/TitanGold',
      canonicalMainSha: '57422305a7db3b035131bf3541704bad92840e57',
      governanceRevision: 'OPS_PILOT_001_S2_B6_R2_EXACT_THIRTEEN_FILE_GOVERNANCE_20261129',
      rule02Blob: governance.blob,
      rule02Digest: governance.digest,
      suitePath: B6_SUITE_PATH,
      venue: 'SIMIN_HYPERV_UBUNTU_VM_TITANGOLD_S2_LAB_ONLY',
      attemptId: 'r7-structural-denied',
      syntheticLabPrincipalId: 'p-r7',
      taskScope: ['t-r7'],
      resourceScope: ['r-r7'],
      permittedOperations: ['BIND_TASK_CLAIM_LEASE_WITH_AUDIT', 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT'],
      maxOperationCount: 2,
      allowedOrdering: ['BIND_TASK_CLAIM_LEASE_WITH_AUDIT', 'RELEASE_TASK_CLAIM_LEASE_WITH_AUDIT'],
      leaseIdempotencyBindingRules: {
        failedAttemptsConsumeBudget: true,
        fencingEpochDistinctFromObservedVersion: true,
        releaseExpectedVersionSource: 'OBSERVED_LEASE_VERSION',
        bindAndReleaseUseDistinctTransactions: true,
        idempotencyBindsTaskActorResourceLease: true,
      },
      exp: Date.now() + 600000,
      expectedNegativeBoundaries: [{
        scenarioId: 'DENY_WRONG_PRINCIPAL',
        consumesAttempt: true,
        authorization: 'INCLUDED_IN_GRANT_BUDGET',
      }],
      workerMcpProductionAuthority: 'DENY',
      scenarioRole: 'P_BIND_RELEASE',
      attemptRole: 'POSITIVE_BIND_RELEASE',
      scenarioId: 'P_BIND_RELEASE',
      preExecutionReplayTargetRule: 'NOT_APPLICABLE',

    });
    assert.equal(validated.ok, true);
    const structural = await executeSignedPlanStructuralRoute({
      plan: validated.plan,
      seamKey: 'r7-structural-denied-boundary',
    });
    assert.equal(structural.authenticLiveAcceptance, false);
    assert.equal(structural.acceptanceClass, 'STRUCTURAL_CONTRACT_VALIDATION');
    assert.equal(structural.stageEvidenceClass, 'EXPECTED_CONTRACT_SEQUENCE_NON_EXECUTION');
    assert.equal(structural.positiveBindReleaseClaimed, false);
    assert.equal(structural.bindSucceeded, false);
    assert.equal(structural.releaseSucceeded, false);
    const bindEvent = structural.observedStageEvents.find((event) => event.stage === 'BIND');
    const releaseEvent = structural.observedStageEvents.find((event) => event.stage === 'RELEASE');
    assert.equal(bindEvent.executed, true);
    assert.equal(bindEvent.success, false);
    assert.equal(bindEvent.positiveOperation, false);
    assert.notEqual(bindEvent.decision, 'ALLOW');
    assert.equal(releaseEvent.executed, true);
    assert.equal(releaseEvent.success, false);
    assert.equal(releaseEvent.positiveOperation, false);
  });
});

describe('T-F02 Rule01 exact pins', () => {
  it('accepts canonical bytes and rejects mutation/empty; binds corrective governance revision', async () => {
    const { readFileSync } = await import('node:fs');
    const verifier = await import('../scripts/s2Tier3OwnerCapabilityVerifier.js');
    const bytes = readFileSync(new URL('../../.cursor/rules/titangold-core-engineering-rules.mdc', import.meta.url));
    const ok = verifier.assertRule01ExactPins(bytes);
    assert.equal(ok.ok, true);
    assert.equal(ok.digest, '2b353abaf96d562198cbf62c4d100400b00e4768b75019c5f946625a44d87f88');
    assert.equal(ok.blob, 'cb1b4b600c66b616af7f747f6bf107987a5a90a8');
    const mutated = Buffer.from(bytes);
    mutated[Math.min(10, mutated.length - 1)] ^= 0x01;
    const bad = verifier.assertRule01ExactPins(mutated);
    assert.equal(bad.ok, false);
    const empty = verifier.assertRule01ExactPins(Buffer.alloc(0));
    assert.equal(empty.ok, false);
    const localRule02 = readFileSync(new URL('../../.cursor/rules/titangold-current-active-work.mdc', import.meta.url), 'utf8');
    const localExpectation = classifyLocalRule02Context(localRule02);
    const gov = verifier.readActualB6Rule02Governance();
    assertReaderMatchesIndependentExpectation(gov, localExpectation);
  });
});

describe('T-F01-B runner retention and T-F02 active governance', () => {
  it('retains scrubbed route evidence and ignores caller authenticity', async () => {
    const runner = await import('../scripts/ownerControlledTier3LocalRunner.js');
    const harness = await import('../src/disposableOpsPilotDbHarness.js');
    const sha = 'ef'.repeat(32);
    const retained = runner.retainTrustedB6RouteEvidence({
      ok: true,
      authenticLiveAcceptance: true,
      acceptanceClass: 'AUTHENTIC_LIVE_ACCEPTANCE',
      decision: 'AUTHENTIC_LIVE_ACCEPTANCE',
      reasons: ['AUTHENTIC_LIVE_ACCEPTANCE', 'DENY'],
      sanitized: {
        ok: true,
        authenticLiveAcceptance: true,
        acceptanceClass: 'AUTHENTIC_LIVE_ACCEPTANCE',
        decision: 'AUTHENTIC_LIVE_ACCEPTANCE',
        transportClassification: 'AUTHENTIC_LIVE_ACCEPTANCE',
        reasons: ['AUTHENTIC_LIVE_ACCEPTANCE', 'ROUTE_DENY'],
      },
      evidence: { authenticLiveAcceptance: true, acceptanceClass: 'AUTHENTIC_LIVE_ACCEPTANCE' },
      sidecar: { authenticLiveAcceptance: true },
      aggregate: {
        authenticLiveAcceptance: true,
        aggregate: {
          accepted: true,
          authenticLiveAcceptance: true,
          acceptanceClass: 'AUTHENTIC_LIVE_ACCEPTANCE',
          liveExecuted: true,
          sqlProven: true,
        },
      },
      attemptId: 'caller-attempt',
      sessionRef: 'caller-session',
      operationPlanSha256: sha,
    });
    assert.equal(retained.authenticLiveAcceptance, false);
    assert.equal(retained.liveExecuted, false);
    assert.equal(retained.sqlProven, false);
    assert.equal(JSON.stringify(retained).includes('AUTHENTIC_LIVE_ACCEPTANCE'), false);
    assert.equal(retained.sanitized.reasons.includes('ROUTE_DENY'), true);
    const injected = await runner.invokeOwnerControlledTier3LocalRunner({
      suitePath: harness.OPS_PILOT_B6_PURPOSE_SCOPED_SUITE_PATH,
      purpose: harness.OPS_PILOT_B6_CAPABILITY_PURPOSE,
      authenticLiveAcceptance: true,
      acceptanceClass: 'AUTHENTIC_LIVE_ACCEPTANCE',
      evidence: { authenticLiveAcceptance: true, decision: 'AUTHENTIC_LIVE_ACCEPTANCE' },
      sanitized: { authenticLiveAcceptance: true, acceptanceClass: 'AUTHENTIC_LIVE_ACCEPTANCE' },
      sidecar: { authenticLiveAcceptance: true },
      attemptId: 'caller-attempt',
    }, { env: {} });
    assert.equal(injected.ok, false);
    assert.notEqual(injected.authenticLiveAcceptance, true);
    assert.equal(injected.postgresActions || 0, 0);
    assert.equal(injected.prepareInvocationCount || 0, 0);
    assert.equal(JSON.stringify(injected).includes('AUTHENTIC_LIVE_ACCEPTANCE'), false);
    assert.equal(harness.OPS_PILOT_APPROVED_TEST_ACTIONS.length, 2);
    assert.equal(harness.OPS_PILOT_B6_LIVE_ELIGIBILITY, true);
  });

  it('validates active governance and Rule01 pins without canonical file mutation', async () => {
    const { readFileSync } = await import('node:fs');
    const { createHash } = await import('node:crypto');
    const verifier = await import('../scripts/s2Tier3OwnerCapabilityVerifier.js');
    // Context separation: production readActualB6Rule02Governance reads this
    // worktree Rule02. Implementation branch may still carry consolidated
    // revision; merge-equivalent diagnostic trees carry exact-four-path canonical.
    const localRule = readFileSync(new URL('../../.cursor/rules/titangold-current-active-work.mdc', import.meta.url), 'utf8');
    // Independent local identity BEFORE invoking the reader/evaluator under test.
    const localExpectation = classifyLocalRule02Context(localRule);
    assert.ok(
      localExpectation.context === 'FAIL_CLOSED' || localExpectation.context === 'EXPECTED_OK',
      `unexpected local Rule02 context ${localExpectation.context}`,
    );
    const { execFileSync } = await import('node:child_process');
    const { existsSync } = await import('node:fs');
    const canonical = resolveTrustedRule02FixtureText(readFileSync, execFileSync, existsSync);
    const activeLine = '**GOVERNANCE_REVISION = OPS_PILOT_001_S2_B6_CANONICAL_RETENTION_RECOVERY_GOVERNANCE_20261221**';
    const EXPECTED_CANONICAL_RULE02_RAW_SHA256 = '8d99d6ab21ee0e24f5929473d8257776bfd3c730cd4c14b213f062a7adfb4649';
    const EXPECTED_CANONICAL_RULE02_GIT_BLOB = 'c09d8377515c402625f8cd58491a385f5b5efb2c';
    const canonRaw = createHash('sha256').update(canonical, 'utf8').digest('hex');
    const canonBlob = gitBlobSha40FromText(canonical);
    assert.equal(canonRaw, EXPECTED_CANONICAL_RULE02_RAW_SHA256);
    assert.equal(canonBlob, EXPECTED_CANONICAL_RULE02_GIT_BLOB);
    assert.equal(canonical.includes(activeLine), true);
    assert.equal(verifier.B6_GOVERNANCE_TEXT_EVALUATOR_AUTHORITATIVE, false);
    // VERIFIED_NEW_CANONICAL_RULE02 fixture: independent digest pins above; expect positive eval.
    const helper = verifier.evaluateB6ActiveGovernanceText(canonical);
    assert.equal(helper.authoritative, false);
    assert.equal(helper.ok, true);
    assert.equal(helper.governanceRevision, 'OPS_PILOT_001_S2_B6_CANONICAL_RETENTION_RECOVERY_GOVERNANCE_20261221');
    // Invoke reader only AFTER independent expectation is established.
    const governance = verifier.readActualB6Rule02Governance();
    assertReaderMatchesIndependentExpectation(governance, localExpectation);
    assert.equal(governance.source, 'CANONICAL_RULE02_FILE');
    assert.equal(governance.gateProgramId, 'TECP-OPS-PILOT-001-CONTROLLED-ONE-TO-FIVE-CURSOR');
    assert.equal(governance.remediationContext, 'TECP-OPS-PILOT-001-S2-B6-R9-CONSOLIDATED-EIGHT-PATH-SECURITY');
    assert.equal(governance.effectiveLiveEligibility, localExpectation.context === 'EXPECTED_OK' && OPS_PILOT_B6_LIVE_ELIGIBILITY === true);
    const historicalOnly = canonical.replace(activeLine, '**STATUS = HISTORICAL_MARKER_ONLY**');
    const historical = verifier.evaluateB6ActiveGovernanceText(historicalOnly);
    assert.equal(historical.ok, false);
    assert.equal(historical.authoritative, false);
    assert.ok(historical.reasons.includes('HISTORICAL_ONLY_GOVERNANCE'));
    assert.notEqual(historical.governanceRevision, 'DLP012_DLP012F_CONSOLIDATED_CLOSEOUT_20261105');
    const stale = verifier.evaluateB6ActiveGovernanceText(canonical.replace(
      activeLine,
      '**GOVERNANCE_REVISION = OPS_PILOT_001_S2_B6_R9_CORRECTIVE_SCOPE_GOVERNANCE_20261201**',
    ));
    assert.equal(stale.ok, false);
    assert.ok(stale.reasons.includes('STALE_ACTIVE_GOVERNANCE_REVISION'));
    // Fenced active-revision markers are invisible to frozen parseRule02 and must not authorize.
    const fenced = verifier.evaluateB6ActiveGovernanceText(
      canonical.replace(
        activeLine,
        '```\n' + activeLine + '\n```',
      ),
    );
    assert.equal(fenced.ok, false);
    assert.ok(
      fenced.reasons.includes('PARSER_ACTIVE_REVISION_REQUIRED')
      || fenced.reasons.includes('HISTORICAL_ONLY_GOVERNANCE')
      || fenced.reasons.includes('STALE_ACTIVE_GOVERNANCE_REVISION'),
      fenced.reasons,
    );
    const repeated = verifier.evaluateB6ActiveGovernanceText(canonical.replace(activeLine, `${activeLine}\n${activeLine}`));
    assert.equal(repeated.ok, false);
    assert.ok(repeated.reasons.includes('REPEATED_ACTIVE_GOVERNANCE_REVISION'));
    const contradictory = verifier.evaluateB6ActiveGovernanceText(canonical.replace(
      activeLine,
      `${activeLine}\n**GOVERNANCE_REVISION = OPS_PILOT_001_S2_B6_R9_STALE_OTHER_20261201**`,
    ));
    assert.equal(contradictory.ok, false);
    assert.ok(contradictory.reasons.includes('CONTRADICTORY_ACTIVE_AUTHORITY'));
    const duplicateAwp = verifier.evaluateB6ActiveGovernanceText(`${canonical}\n### Active Work Package — SECOND\n**SLICE_ID = TECP-OPS-PILOT-001-CONTROLLED-ONE-TO-FIVE-CURSOR**\n`);
    assert.equal(duplicateAwp.ok, false);
    assert.ok(duplicateAwp.reasons.includes('DUPLICATE_ACTIVE_AWP'));
    const wrongGate = verifier.evaluateB6ActiveGovernanceText(canonical.replaceAll(
      'TECP-OPS-PILOT-001-CONTROLLED-ONE-TO-FIVE-CURSOR',
      'TECP-OPS-PILOT-001-WRONG-GATE',
    ));
    assert.equal(wrongGate.ok, false);
    assert.ok(wrongGate.reasons.includes('WRONG_GATE_PROGRAM_IDENTITY') || wrongGate.reasons.includes('MALFORMED_ACTIVE_GOVERNANCE') || wrongGate.reasons.includes('CONTRADICTORY_ACTIVE_AUTHORITY'));
    const wrongContext = verifier.evaluateB6ActiveGovernanceText(canonical.replace(
      '**TECP_OPS_PILOT_001_S2_B6_R9_REMEDIATION_SUB_SLICE_ID = TECP-OPS-PILOT-001-S2-B6-R9-CONSOLIDATED-EIGHT-PATH-SECURITY**',
      '**TECP_OPS_PILOT_001_S2_B6_R9_REMEDIATION_SUB_SLICE_ID = TECP-OPS-PILOT-001-S2-B6-R9-CORRECTIVE-SECURITY**',
    ));
    assert.equal(wrongContext.ok, false);
    assert.ok(wrongContext.reasons.includes('REMEDIATION_CONTEXT_MISMATCH'));
    const malformed = verifier.evaluateB6ActiveGovernanceText('not governance');
    assert.equal(malformed.ok, false);
    assert.ok(malformed.reasons.includes('MALFORMED_ACTIVE_GOVERNANCE'));
    const rule01 = readFileSync(new URL('../../.cursor/rules/titangold-core-engineering-rules.mdc', import.meta.url));
    const pins = verifier.assertRule01ExactPins(rule01);
    assert.equal(pins.ok, true);
    const wrongSha = verifier.assertRule01ExactPins(rule01, pins.blob, 'ab'.repeat(32));
    assert.equal(wrongSha.ok, false);
    assert.ok(wrongSha.reasons.includes('RULE01_DIGEST_MISMATCH'));
    assert.equal(wrongSha.reasons.includes('RULE01_BLOB_MISMATCH'), false);
    const wrongBlob = verifier.assertRule01ExactPins(rule01, 'a'.repeat(40), pins.digest);
    assert.equal(wrongBlob.ok, false);
    assert.ok(wrongBlob.reasons.includes('RULE01_BLOB_MISMATCH'));
    assert.equal(wrongBlob.reasons.includes('RULE01_DIGEST_MISMATCH'), false);
    const helperBypass = verifier.assertRule01ExactPins(Buffer.from('fixture-rule01-bytes-not-canonical!!'), 'ignored', 'ignored');
    assert.equal(helperBypass.ok, false);
    const mutated = Buffer.from(rule01);
    mutated[20] ^= 0xff;
    const mutatedDigest = createHash('sha256').update(mutated).digest('hex');
    const mutatedHeader = Buffer.from(`blob ${mutated.length}\0`, 'utf8');
    const mutatedBlob = createHash('sha1').update(mutatedHeader).update(mutated).digest('hex');
    const nonAuthoritative = verifier.assertRule01ExactPins(mutated, mutatedBlob, mutatedDigest);
    assert.equal(nonAuthoritative.ok, true);
    const source = readFileSync(new URL('../scripts/s2Tier3OwnerCapabilityVerifier.js', import.meta.url), 'utf8');
    const readerStart = source.indexOf('function readActualB6Rule01Governance()');
    const readerEnd = source.indexOf('function primaryGovernanceToken');
    const reader = source.slice(readerStart, readerEnd);
    assert.equal(reader.includes('assertRule01ExactPins(bytes, EXPECTED_RULE01_GIT_BLOB, EXPECTED_RULE01_SHA256)'), true);
    assert.equal(/function readActualB6Rule01Governance\(/.test(reader), true);
    assert.equal(reader.includes('expectation'), false);
    const freshAt = source.indexOf('const freshRule01 = readActualB6Rule01Governance();');
    const sharedAt = source.indexOf('runFinalRule01GuardAndContinuation(freshRule01', freshAt);
    assert.ok(freshAt > 0 && sharedAt > freshAt);
    const afterFresh = source.slice(freshAt, sharedAt + 1400);
    assert.equal(afterFresh.includes('runFinalRule01GuardAndContinuation(freshRule01'), true);
    assert.equal(afterFresh.includes('replay.consumeAtomic'), true);
    assert.equal(afterFresh.includes('consumed: false'), true);
    assert.equal(afterFresh.includes('consumeAttempted: false'), true);
    assert.equal(source.includes('text.includes(revisionMarker)'), false);
    assert.equal(source.includes('parseRule02'), true);
  });
});


function gitBlobSha40FromText(text) {
  const body = Buffer.from(String(text), 'utf8');
  const header = Buffer.from(`blob ${body.length}\0`, 'utf8');
  return createHash('sha1').update(header).update(body).digest('hex');
}

function classifyLocalRule02Context(localText) {
  const digest = createHash('sha256').update(String(localText), 'utf8').digest('hex');
  const blob = gitBlobSha40FromText(localText);
  if (digest === '7d27bddd575facb51ff0f553c08df82047b1ffe13f8603a3487b17829faa8fad' && blob === '20592c539fdca9d0114fed22495e12e8241e389e') {
    return Object.freeze({
      context: 'FAIL_CLOSED',
      digest,
      blob,
      expectedOk: false,
      expectedRevision: 'OPS_PILOT_001_S2_B6_R9_CONSOLIDATED_EIGHT_PATH_REMEDIATION_20261201',
      mandatoryReasons: Object.freeze(['STALE_ACTIVE_GOVERNANCE_REVISION']),
    });
  }
  if (digest === '16d86cc820c70c9ea4d23120d18b60dee8857bb0cfbeb26aeeb8a2cae600753e' && blob === 'd0734f79d403a329b109751626e4a7e2276a4129') {
    return Object.freeze({
      context: 'FAIL_CLOSED',
      digest,
      blob,
      expectedOk: false,
      expectedRevision: 'OPS_PILOT_001_S2_B6_R9_PR355_FINAL_EVIDENCE_CONTRACT_COMPLETION_GOVERNANCE_20261203',
      mandatoryReasons: Object.freeze(['STALE_ACTIVE_GOVERNANCE_REVISION']),
    });
  }
  if (digest === '4e0d7fa5a78b383fc15634fe39114247621e26ad9580c88c8697c1129859c4a5' && blob === '197f3333cb2bed3f18bba6f9258b23786424a2ea') {
    return Object.freeze({
      context: 'FAIL_CLOSED',
      digest,
      blob,
      expectedOk: false,
      expectedRevision: 'OPS_PILOT_001_S2_B6_PR360_REPLAY_REVOCATION_CONTRACT_CORRECTION_20261204',
      mandatoryReasons: Object.freeze(['STALE_ACTIVE_GOVERNANCE_REVISION']),
    });
  }
  if (digest === 'ff89dc51258d9873d99ec7ab8591fec5f8c4bc00097a6949a6c6145ef27ae54e' && blob === '5351b1cd48802d48964eb4c96011f1831fbe8c20') {
    return Object.freeze({
      context: 'FAIL_CLOSED',
      digest,
      blob,
      expectedOk: false,
      expectedRevision: 'OPS_PILOT_001_S2_B6_PR361_CONSOLIDATED_SEMANTIC_EVIDENCE_CLOSURE_GOVERNANCE_20261206',
      mandatoryReasons: Object.freeze(['STALE_ACTIVE_GOVERNANCE_REVISION']),
    });
  }
  if (digest === '2f3579ebb3bd33a16485ca0280ed286dc2798da6f3184e571dc97d58dd4ccfcd' && blob === 'b0132bd22088d6cc4e12430511ef1f65dce9cc8b') {
    return Object.freeze({
      context: 'FAIL_CLOSED',
      digest,
      blob,
      expectedOk: false,
      expectedRevision: 'OPS_PILOT_001_S2_B6_PR361_CONTROLLED_TEST_DRIVEN_ACCEPTANCE_GOVERNANCE_20261207',
      mandatoryReasons: Object.freeze(['STALE_ACTIVE_GOVERNANCE_REVISION']),
    });
  }
  if (digest === '65367d7b4252447caf86eb3acdf07dbe73f8d7985ce886f770f7db63ae86c92d' && blob === 'b9c81e092434b68fc2227a7f2ced60f78b9a99e3') {
    return Object.freeze({
      context: 'FAIL_CLOSED',
      digest,
      blob,
      expectedOk: false,
      expectedRevision: 'OPS_PILOT_001_S2_B6_PR361_EXPIRED_AUTHORITY_RECOVERY_GOVERNANCE_20261208',
      mandatoryReasons: Object.freeze(['STALE_ACTIVE_GOVERNANCE_REVISION']),
    });
  }
  if (digest === '32a8924b9ca8326608a62d71fcbdbf3084f65b7b3f7efda393eb62f80fefbf31' && blob === '490444967afad82a3ee4a77e90022a23f8087140') {
    return Object.freeze({
      context: 'FAIL_CLOSED',
      digest,
      blob,
      expectedOk: false,
      expectedRevision: 'OPS_PILOT_001_S2_B6_GENUINE_EXECUTION_GRAPH_COMPLETION_GOVERNANCE_20261212',
      mandatoryReasons: Object.freeze(['STALE_ACTIVE_GOVERNANCE_REVISION']),
    });
  }
  if (digest === '8005abbe77fabda7bd1c9e072e0cf334fb48873e662b0af2e1c005a295f199c5' && blob === 'b18bc7050a45b014d884d8aa6a4363f5b986b09e') {
    return Object.freeze({
      context: 'FAIL_CLOSED',
      digest,
      blob,
      expectedOk: false,
      expectedRevision: 'OPS_PILOT_001_S2_B6_B1_SHARED_SIGNATURE_ACTIVATION_GOVERNANCE_20261218',
      mandatoryReasons: Object.freeze(['STALE_ACTIVE_GOVERNANCE_REVISION']),
    });
  }
  if (digest === 'a59673f2a5a0aaf0c51d0cdffa4d28b1d31dd23d5af7163f64ccbc5c1eb4574c' && blob === 'aa2730f1e5407e28de9b84cc04c41ed89c85ae77') {
    return Object.freeze({
      context: 'FAIL_CLOSED',
      digest,
      blob,
      expectedOk: false,
      expectedRevision: 'OPS_PILOT_001_S2_B6_OWNER_LIFECYCLE_OBSERVER_GOVERNANCE_20261221',
      mandatoryReasons: Object.freeze(['STALE_ACTIVE_GOVERNANCE_REVISION']),
    });
  }
  if (digest === '118222175a259702aae4d026dcc8cce3d4e0e8924c63454aab04cdb86fd818db' && blob === 'da7820aa38d1f5d0c686f1891cbb71b47bcba81c') {
    return Object.freeze({
      context: 'FAIL_CLOSED',
      digest,
      blob,
      expectedOk: false,
      expectedRevision: 'OPS_PILOT_001_S2_B6_OWNER_LIFECYCLE_OBSERVER_PIN_RECOVERY_GOVERNANCE_20261221',
      mandatoryReasons: Object.freeze(['STALE_ACTIVE_GOVERNANCE_REVISION']),
    });
  }
  if (digest === '8d99d6ab21ee0e24f5929473d8257776bfd3c730cd4c14b213f062a7adfb4649' && blob === 'c09d8377515c402625f8cd58491a385f5b5efb2c') {
    return Object.freeze({
      context: 'EXPECTED_OK',
      digest,
      blob,
      expectedOk: true,
      expectedRevision: 'OPS_PILOT_001_S2_B6_CANONICAL_RETENTION_RECOVERY_GOVERNANCE_20261221',
      mandatoryReasons: Object.freeze([]),
    });
  }
  if (digest === '32aaa163a473a0b8e358690f62bd0706ba76b4ae23b62594fa32f995753d3422' && blob === '3a9f0360d89c8571425c3b6f5c7d4eb4a0d98c5c') {
    return Object.freeze({
      context: 'FAIL_CLOSED',
      digest,
      blob,
      expectedOk: false,
      expectedRevision: 'OPS_PILOT_001_S2_B6_PR361_SOURCE_PROVEN_RESIDUAL_DEFECT_CLOSURE_GOVERNANCE_20261205',
      mandatoryReasons: Object.freeze(['STALE_ACTIVE_GOVERNANCE_REVISION']),
    });
  }
  return Object.freeze({
    context: 'REJECT',
    digest,
    blob,
    expectedOk: null,
    expectedRevision: null,
    mandatoryReasons: Object.freeze(['UNKNOWN_OR_MODIFIED_LOCAL_RULE02']),
  });
}

function assertReaderMatchesIndependentExpectation(governance, expectation) {
  if (expectation.context === 'REJECT') {
    assert.fail(`UNKNOWN_OR_MODIFIED_LOCAL_RULE02 digest=${expectation.digest} blob=${expectation.blob}`);
  }
  assert.equal(governance.digest, expectation.digest);
  assert.equal(governance.blob, expectation.blob);
  assert.equal(governance.ok, expectation.expectedOk);
  assert.equal(governance.governanceRevision, expectation.expectedRevision);
  for (const reason of expectation.mandatoryReasons) {
    assert.ok(governance.reasons && governance.reasons.includes(reason), governance.reasons);
  }
  const expectEffective = expectation.context === 'EXPECTED_OK'
    && expectation.expectedOk === true
    && OPS_PILOT_B6_LIVE_ELIGIBILITY === true;
  assert.equal(governance.effectiveLiveEligibility, expectEffective);
}

function assertCanonicalRule02FixtureBytes(text) {
  const raw = createHash('sha256').update(String(text), 'utf8').digest('hex');
  const blob = gitBlobSha40FromText(text);
  if (raw !== '8d99d6ab21ee0e24f5929473d8257776bfd3c730cd4c14b213f062a7adfb4649' || blob !== 'c09d8377515c402625f8cd58491a385f5b5efb2c') {
    throw new Error(`CANONICAL_RULE02_FIXTURE_MISMATCH raw=${raw} blob=${blob}`);
  }
  return String(text);
}

function resolveTrustedRule02FixtureText(readFileSync, execFileSync, existsSync) {
  const candidates = [];
  const envPath = process.env.TITANGOLD_TRUSTED_RULE02;
  if (typeof envPath === 'string' && envPath.length > 0 && existsSync(envPath)) {
    candidates.push(readFileSync(envPath, 'utf8'));
  }
    const trustedRefs = [
    '86c6803e991080f89a019ad1d4ba39e032eb325b',
    'cd826d6f',
    '853d0132',
    '7338352d23585711412630804dd3688687642fba',
    '7338352d',
    '7ea24d4c4a4b5ac561799c4bee65dfe4f97a5667',
    '7ea24d4c',
    '17f042edffeaa6a26769e3e95c6b5cb4bffb475d',
    '17f042ed',
    '390cf7dfe27631f1845a550cbd3992dd09fdcd54',
    '390cf7df',
    '5ae21987e9d9c7d50afeeaa34839bdf3b347728d',
    '5ae21987',
  ];
  for (const ref of trustedRefs) {
    try {
      const text = execFileSync(
        'git',
        ['show', `${ref}:.cursor/rules/titangold-current-active-work.mdc`],
        { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
      );
      if (typeof text === 'string') candidates.push(text);
    } catch {
      // try next ref
    }
  }
  const relativeCandidates = [
    new URL('../../.cursor/rules/titangold-current-active-work.mdc', import.meta.url),
  ];
  for (const u of relativeCandidates) {
    try {
      const candidatePath = u.pathname;
      if (existsSync(candidatePath)) {
        candidates.push(readFileSync(candidatePath, 'utf8'));
      }
    } catch {
      // continue
    }
  }
  for (const text of candidates) {
    try {
      return assertCanonicalRule02FixtureBytes(text);
    } catch {
      // reject non-canonical bytes even if revision substring remains
    }
  }
  throw new Error('TRUSTED_RULE02_FIXTURE_UNAVAILABLE');
}


describe('PR355 minimum two-path proof-correction discriminators', () => {
  const ACTIVE_LINE = '**GOVERNANCE_REVISION = OPS_PILOT_001_S2_B6_CANONICAL_RETENTION_RECOVERY_GOVERNANCE_20261221**';
  const REVISION = 'OPS_PILOT_001_S2_B6_CANONICAL_RETENTION_RECOVERY_GOVERNANCE_20261221';
  const REM_LINE = '**TECP_OPS_PILOT_001_S2_B6_R9_REMEDIATION_SUB_SLICE_ID = TECP-OPS-PILOT-001-S2-B6-R9-CONSOLIDATED-EIGHT-PATH-SECURITY**';
  const REM_VALUE = 'TECP-OPS-PILOT-001-S2-B6-R9-CONSOLIDATED-EIGHT-PATH-SECURITY';

  async function load() {
    const { readFileSync, existsSync } = await import('node:fs');
    const { execFileSync } = await import('node:child_process');
    const verifier = await import('../scripts/s2Tier3OwnerCapabilityVerifier.js');
    const canonical = resolveTrustedRule02FixtureText(readFileSync, execFileSync, existsSync);
    return { readFileSync, existsSync, execFileSync, verifier, canonical };
  }

  function insertAfterHeading(text, headingRegex, insertLine) {
    const lines = text.split(/\r?\n/);
    let idx = -1;
    for (let i = 0; i < lines.length; i += 1) {
      if (headingRegex.test(lines[i])) {
        idx = i;
        break;
      }
    }
    if (idx < 0) throw new Error('HEADING_NOT_FOUND');
    let at = idx + 1;
    while (at < lines.length && lines[at].trim() === '') at += 1;
    lines.splice(at, 0, insertLine);
    return lines.join('\n');
  }

  it('counts parser-equivalent active revision and remediation cardinality', async () => {
    const { verifier, canonical } = await load();
    const allow = verifier.evaluateB6ActiveGovernanceText(canonical);
    assert.equal(allow.ok, true);
    assert.equal(allow.authoritative, false);
    assert.equal(allow.governanceRevision, REVISION); // F-synced OPS_PILOT_001_S2_B6_CANONICAL_RETENTION_RECOVERY_GOVERNANCE_20261221

    const forms = [
      ['plain', `GOVERNANCE_REVISION = ${REVISION}`],
      ['dash', `- GOVERNANCE_REVISION = ${REVISION}`],
      ['asterisk', `* GOVERNANCE_REVISION = ${REVISION}`],
      ['label', `**GOVERNANCE_REVISION (canonical) = ${REVISION}**`],
      ['bold', ACTIVE_LINE],
    ];
    for (const [name, line] of forms) {
      const repeated = verifier.evaluateB6ActiveGovernanceText(canonical.replace(ACTIVE_LINE, `${ACTIVE_LINE}\n${line}`));
      assert.equal(repeated.ok, false, name);
      assert.ok(repeated.reasons.includes('REPEATED_ACTIVE_GOVERNANCE_REVISION'), name);
    }

    const contradictory = verifier.evaluateB6ActiveGovernanceText(canonical.replace(
      ACTIVE_LINE,
      `${ACTIVE_LINE}\nGOVERNANCE_REVISION = OTHER_REVISION_VALUE`,
    ));
    assert.equal(contradictory.ok, false);
    assert.ok(contradictory.reasons.includes('CONTRADICTORY_ACTIVE_AUTHORITY'));

    const missing = verifier.evaluateB6ActiveGovernanceText(canonical.replace(ACTIVE_LINE, '**STATUS = HISTORICAL_MARKER_ONLY**'));
    assert.equal(missing.ok, false);
    assert.ok(missing.reasons.includes('HISTORICAL_ONLY_GOVERNANCE'));

    const stale = verifier.evaluateB6ActiveGovernanceText(canonical.replace(
      ACTIVE_LINE,
      '**GOVERNANCE_REVISION = OPS_PILOT_001_S2_B6_R9_CONSOLIDATED_EIGHT_PATH_REMEDIATION_20261201**',
    ));
    assert.equal(stale.ok, false);
    assert.ok(stale.reasons.includes('STALE_ACTIVE_GOVERNANCE_REVISION'));

    const fenced = verifier.evaluateB6ActiveGovernanceText(canonical.replace(
      ACTIVE_LINE,
      `${ACTIVE_LINE}\n\`\`\`\n**GOVERNANCE_REVISION = FENCED_DECOY**\n\`\`\`\n`,
    ));
    assert.equal(fenced.ok, true);
    assert.equal(fenced.governanceRevision, REVISION);

    const historical = verifier.evaluateB6ActiveGovernanceText(`${canonical}\n### Historical — decoy revision\n**GOVERNANCE_REVISION = NOT_ACTIVE_DECOY**\n`);
    assert.equal(historical.ok, true);
    assert.equal(historical.governanceRevision, REVISION);

    const second = verifier.evaluateB6ActiveGovernanceText(`${canonical}\n### Active Work Package — SECOND\n**SLICE_ID = TECP-OPS-PILOT-001-CONTROLLED-ONE-TO-FIVE-CURSOR**\n`);
    assert.equal(second.ok, false);
    assert.ok(second.reasons.includes('DUPLICATE_ACTIVE_AWP'));

    const remDup = verifier.evaluateB6ActiveGovernanceText(canonical.replace(REM_LINE, `${REM_LINE}\n${REM_LINE}`));
    assert.equal(remDup.ok, false);
    assert.ok(remDup.reasons.includes('REPEATED_ACTIVE_REMEDIATION_CONTEXT'));

    const remPlain = verifier.evaluateB6ActiveGovernanceText(canonical.replace(
      REM_LINE,
      `${REM_LINE}\nTECP_OPS_PILOT_001_S2_B6_R9_REMEDIATION_SUB_SLICE_ID = ${REM_VALUE}`,
    ));
    assert.equal(remPlain.ok, false);
    assert.ok(remPlain.reasons.includes('REPEATED_ACTIVE_REMEDIATION_CONTEXT'));

    const remContra = verifier.evaluateB6ActiveGovernanceText(canonical.replace(
      REM_LINE,
      `${REM_LINE}\nTECP_OPS_PILOT_001_S2_B6_R9_REMEDIATION_SUB_SLICE_ID = TECP-OPS-PILOT-001-OTHER`,
    ));
    assert.equal(remContra.ok, false);
    assert.ok(remContra.reasons.includes('CONTRADICTORY_REMEDIATION_CONTEXT'));


    const snapDup = insertAfterHeading(
      canonical,
      /^## Canonical Project Progress Snapshot/,
      `GOVERNANCE_REVISION = ${REVISION}`,
    );
    assert.equal(verifier.evaluateB6ActiveGovernanceText(snapDup).ok, false);

    const nextContra = insertAfterHeading(
      canonical,
      /^## Next Owner gate$/,
      'GOVERNANCE_REVISION = OPS_PILOT_001_S2_B6_R9_GOVERNANCE_SYNC_20261130',
    );
    const nextBad = verifier.evaluateB6ActiveGovernanceText(nextContra);
    assert.equal(nextBad.ok, false);
    assert.ok(nextBad.reasons.includes('CONTRADICTORY_ACTIVE_AUTHORITY'));

    const remMissing = verifier.evaluateB6ActiveGovernanceText(canonical.replace(REM_LINE, '**STATUS = NO_REMEDIATION_ASSIGNMENT**'));
    assert.equal(remMissing.ok, false);
    assert.ok(remMissing.reasons.includes('REMEDIATION_CONTEXT_MISMATCH'));
  });

  it('requires an independent execution binding and serializes only the bounded schema', async () => {
    const { readFileSync } = await import('node:fs');
    const runtime = await import('../src/b6OwnerAuthorizedDisposableMutationRuntime.js');
    const runner = await import('../scripts/ownerControlledTier3LocalRunner.js');
    const harnessSrc = readFileSync(new URL('../src/disposableOpsPilotDbHarness.js', import.meta.url), 'utf8');
    const runnerSrc = readFileSync(new URL('../scripts/ownerControlledTier3LocalRunner.js', import.meta.url), 'utf8');
    const runtimeSrc = readFileSync(new URL('../src/b6OwnerAuthorizedDisposableMutationRuntime.js', import.meta.url), 'utf8');
    const sha = 'ab'.repeat(32);
    const previous = { attemptId: 'ATTEMPT_A', sessionRef: sha, operationPlanSha256: 'cd'.repeat(32) };
    const current = { attemptId: 'ATTEMPT_B', sessionRef: sha, operationPlanSha256: 'cd'.repeat(32) };
    const mismatch = runtime.compareIndependentExecutionBinding(previous, current);
    assert.equal(mismatch.decision, 'MISMATCH');
    assert.equal(mismatch.authoritative, false);
    assert.equal(mismatch.grantsAuthenticity, false);
    assert.equal(mismatch.authenticLiveAcceptance, false);
    const matched = runtime.compareIndependentExecutionBinding(previous, { ...previous, authenticLiveAcceptance: true });
    assert.equal(matched.decision, 'MATCH_NON_AUTHORITATIVE');
    assert.equal(matched.grantsAuthenticity, false);
    assert.equal(matched.authenticLiveAcceptance, false);
    const incomplete = runtime.compareIndependentExecutionBinding(previous, { attemptId: 'ATTEMPT_A' });
    assert.equal(incomplete.decision, 'INCOMPLETE');
    assert.equal(incomplete.grantsAuthenticity, false);

    const hostile = {
      authenticLiveAcceptance: true,
      acceptanceClass: 'AUTHENTIC_LIVE_ACCEPTANCE',
      liveExecuted: true,
      sqlProven: true,
      testOnly: true,
      secret: 'CANARY_SECRET_SHOULD_NOT_APPEAR',
      extraCallerField: 'INJECTED_CALLER_FIELD',
      cases: [{ caseId: 'LEASE_FENCING_OWNERSHIP', passed: true, rawDump: 'RAW_AGGREGATE_DUMP' }],
      observations: [{ caseId: 'PRODUCER_OBS', rawDump: 'RAW_AGGREGATE_DUMP' }],
    };
    for (const expected of [undefined, { attemptId: 'ATTEMPT_A' }, previous, current]) {
      const projected = runtime.projectTrustedLatchedAggregateEvidence(hostile, expected);
      assert.equal(projected.authenticLiveAcceptance, false);
      assert.equal(projected.liveExecuted, false);
      assert.equal(projected.sqlProven, false);
    }
    const structuralCopy = runtime.projectTrustedLatchedAggregateEvidence({ ...hostile }, previous);
    assert.equal(structuralCopy.authenticLiveAcceptance, false);
    const foreign = runtime.projectTrustedLatchedAggregateEvidence({ aggregate: hostile }, previous);
    assert.equal(foreign.authenticLiveAcceptance, false);

    const encoded = runtime.serializeTrustedLatchedAggregateEvidence(hostile, previous);
    const expectedBytes = '{"schema":"TRUSTED_BOUNDED_EVIDENCE_V1","authoritative":false,"grantsAuthenticity":false,"serializedFormAuthoritative":false,"authenticLiveAcceptance":false,"acceptanceClass":"NOT_EXECUTED","liveExecuted":false,"sqlProven":false,"scenarioBudget":null,"sqlAttemptCount":null,"sqlSuccessCount":null,"sqlRollbackCount":null,"cases":[{"caseId":"LEASE_FENCING_OWNERSHIP","passed":true}],"observations":[{"caseId":"PRODUCER_OBS"}],"attemptId":null,"sessionRef":null,"operationPlanSha256":null,"redactionFinding":"S2_EVIDENCE_REDACTION_001_OPEN"}';
    assert.equal(encoded, expectedBytes);
    assert.equal(encoded.includes('CANARY_SECRET_SHOULD_NOT_APPEAR'), false);
    assert.equal(encoded.includes('INJECTED_CALLER_FIELD'), false);
    assert.equal(encoded.includes('RAW_AGGREGATE_DUMP'), false);
    assert.equal(encoded.includes('AUTHENTIC_LIVE_ACCEPTANCE'), false);
    const missingBinding = runtime.serializeTrustedLatchedAggregateEvidence(hostile);
    assert.equal(missingBinding, expectedBytes);

    const route = {
      aggregate: { aggregate: hostile, authenticLiveAcceptance: true },
      attemptId: 'COPIED_ROUTE_ATTEMPT',
      sessionRef: sha,
      operationPlanSha256: 'cd'.repeat(32),
      authenticLiveAcceptance: true,
    };
    const copied = runner.retainTrustedB6RouteEvidence(route, {
      attemptId: route.attemptId,
      sessionRef: route.sessionRef,
      operationPlanSha256: route.operationPlanSha256,
    });
    assert.equal(copied.authenticLiveAcceptance, false);
    assert.equal(copied.trustedSerializationAuthoritative, false);
    assert.equal(copied.trustedSerialization, runtime.serializeTrustedLatchedAggregateEvidence(hostile, {
      attemptId: route.attemptId,
      sessionRef: route.sessionRef,
      operationPlanSha256: route.operationPlanSha256,
    }));
    const omitted = runner.retainTrustedB6RouteEvidence(route);
    assert.equal(omitted.authenticLiveAcceptance, false);
    assert.equal(omitted.liveExecuted, false);
    assert.equal(omitted.sqlProven, false);

    const retainStart = runnerSrc.indexOf('export function retainTrustedB6RouteEvidence');
    const retainEnd = runnerSrc.indexOf('export function getRunnerImportSideEffectsReport');
    const retainBody = runnerSrc.slice(retainStart, retainEnd);
    assert.equal(retainBody.includes('route.attemptId'), false);
    assert.equal(retainBody.includes('route.sessionRef'), false);
    assert.equal(retainBody.includes('route.operationPlanSha256'), false);
    assert.equal(retainBody.includes('expectedCurrentExecutionBinding'), true);
    assert.equal(retainBody.includes('serializeTrustedLatchedAggregateEvidence'), true);
    const invokeAt = runnerSrc.indexOf('deriveB6ExecutionBindingFromConsumedProvenance(');
    const routeAt = runnerSrc.indexOf('runB6HarnessOwnedRoute(', invokeAt);
    assert.ok(invokeAt > 0 && routeAt > invokeAt);

    const producerAt = harnessSrc.indexOf('const producerBinding = {');
    const producer = harnessSrc.slice(producerAt, producerAt + 400);
    assert.equal(producer.includes('pendingSqlPhase.attemptId'), false);
    assert.equal(producer.includes('pendingSqlPhase.sessionRef'), false);
    assert.equal(producer.includes('pendingSqlPhase.operationPlanSha256'), false);
    assert.equal(harnessSrc.includes('b6LiveGraphFollowUp.set(spec.controller'), true);
    assert.equal(runnerSrc.includes('deriveB6ExecutionBindingFromConsumedProvenance'), true);
    assert.equal(runnerSrc.includes('validateB6OperationPlan'), true);

    const projectorAt = runtimeSrc.indexOf('export function projectTrustedLatchedAggregateEvidence');
    const projector = runtimeSrc.slice(projectorAt, runtimeSrc.indexOf('export function serializeTrustedLatchedAggregateEvidence'));
    assert.equal(projector.includes('MATCH_NON_AUTHORITATIVE'), true);
    assert.equal(projector.includes('expectedProvided'), false);
    assert.equal(projector.includes('arguments.length >= 2'), false);
    // Positive latched restoration remains a separate live proof. Offline tests do not mint authenticLatch.
  });

  it('proves shared Rule01 guard inert FAIL=0 PASS=1 and Snapshot qualifier denials', async () => {
    const { readFileSync } = await import('node:fs');
    const { execFileSync } = await import('node:child_process');
    const { existsSync } = await import('node:fs');
    const verifier = await import('../scripts/s2Tier3OwnerCapabilityVerifier.js');
    let realConsumeCalls = 0;
    const replay = {
      consumeAtomic() {
        realConsumeCalls += 1;
        return { ok: true, outcome: 'CLAIM_CONSUMED_SUCCESSFULLY' };
      },
    };
    const mismatch = verifier.assertRule01ExactPins(Buffer.from('fixture-rule01-bytes-not-canonical!!'));
    assert.equal(mismatch.ok, false);
    let failProbe = 0;
    const refused = verifier.evaluateFinalRule01BeforeConsume(replay, mismatch, () => { failProbe += 1; });
    assert.equal(refused.finalRule01Validation, 'FAIL');
    assert.equal(refused.consumed, false);
    assert.equal(refused.consumeAttempted, false);
    assert.equal(refused.atomicConsumeCallCount, 0);
    assert.equal(refused.actualInertContinuationCalls, 0);
    assert.equal(failProbe, 0);
    assert.equal(refused.grantsConsumeAuthority, false);
    assert.equal(realConsumeCalls, 0);

    const unread = verifier.evaluateFinalRule01BeforeConsume(replay, { ok: false, reasons: ['RULE01_UNREADABLE'] }, () => { failProbe += 1; });
    assert.equal(unread.finalRule01Validation, 'FAIL');
    assert.equal(unread.actualInertContinuationCalls, 0);
    assert.equal(failProbe, 0);
    assert.equal(realConsumeCalls, 0);

    let passProbe = 0;
    const attackerHashes = verifier.evaluateFinalRule01BeforeConsume(replay, {
      ok: true,
      expectedSha256: 'ab'.repeat(32),
      expectedGitBlob: 'a'.repeat(40),
    }, () => { passProbe += 1; });
    assert.equal(attackerHashes.finalRule01Validation, 'PASS');
    assert.equal(attackerHashes.grantsConsumeAuthority, false);
    assert.equal(attackerHashes.atomicConsumeCallCount, 1);
    assert.equal(attackerHashes.actualInertContinuationCalls, 1);
    assert.equal(passProbe, 1);
    assert.equal(attackerHashes.consumed, false);
    assert.equal(attackerHashes.consumeAttempted, false);
    assert.equal(realConsumeCalls, 0);

    const source = readFileSync(new URL('../scripts/s2Tier3OwnerCapabilityVerifier.js', import.meta.url), 'utf8');
    assert.equal(source.includes('function runFinalRule01GuardAndContinuation'), true);
    assert.equal(source.includes('atomicConsumeCallCount: failed ? 0 : 1'), false);
    const freshAt = source.indexOf('const freshRule01 = readActualB6Rule01Governance();');
    const sharedAt = source.indexOf('runFinalRule01GuardAndContinuation(freshRule01', freshAt);
    assert.ok(freshAt > 0 && sharedAt > freshAt);
    const between = source.slice(freshAt, sharedAt + 160);
    assert.equal(between.includes('runFinalRule01GuardAndContinuation(freshRule01'), true);
    assert.equal(between.includes('replay.consumeAtomic'), true);
    const gate = source.slice(
      source.indexOf('export function evaluateFinalRule01BeforeConsume'),
      source.indexOf('export function evaluateB6ActiveGovernanceText'),
    );
    assert.equal(gate.includes('consumeAtomic'), false);
    assert.equal(gate.includes('runFinalRule01GuardAndContinuation'), true);
    assert.equal(gate.includes('grantsConsumeAuthority: false'), true);
    assert.equal(gate.includes('actualInertContinuationCalls'), true);

    // Finding E fixture rejection discriminators
    const canonical = resolveTrustedRule02FixtureText(readFileSync, execFileSync, existsSync);
    assert.equal(createHash('sha256').update(canonical, 'utf8').digest('hex'), '8d99d6ab21ee0e24f5929473d8257776bfd3c730cd4c14b213f062a7adfb4649');
    assert.equal(gitBlobSha40FromText(canonical), 'c09d8377515c402625f8cd58491a385f5b5efb2c');
    const oneByte = `${canonical}x`;
    let rejected = false;
    try {
      assertCanonicalRule02FixtureBytes(oneByte);
    } catch {
      rejected = true;
    }
    assert.equal(rejected, true);
    const revisionMarker = 'OPS_PILOT_001_S2_B6_CANONICAL_RETENTION_RECOVERY_GOVERNANCE_20261221';
    assert.equal(canonical.includes(revisionMarker), true);
    // Keep revision substring; alter one leading byte so digest/blob diverge.
    const altered = `X${canonical.slice(1)}`;
    assert.equal(altered.includes(revisionMarker), true);
    let rejected2 = false;
    try {
      assertCanonicalRule02FixtureBytes(altered);
    } catch {
      rejected2 = true;
    }
    assert.equal(rejected2, true);
    // Old governance bytes must not pass as canonical positive fixture.
    let rejectedOld = false;
    try {
      assertCanonicalRule02FixtureBytes(canonical.replace('OPS_PILOT_001_S2_B6_CANONICAL_RETENTION_RECOVERY_GOVERNANCE_20261221', 'OPS_PILOT_001_S2_B6_R9_PR355_EXACT_FOUR_PATH_TERMINAL_CORRECTIVE_GOVERNANCE_20261202'));
    } catch {
      rejectedOld = true;
    }
    assert.equal(rejectedOld, true);

    // Finding A: Snapshot CLOSEOUT/SUPERSEDED qualifiers must not escape cardinality checks
    const ACTIVE_LINE = '**GOVERNANCE_REVISION = OPS_PILOT_001_S2_B6_CANONICAL_RETENTION_RECOVERY_GOVERNANCE_20261221**';
    const REVISION = 'OPS_PILOT_001_S2_B6_CANONICAL_RETENTION_RECOVERY_GOVERNANCE_20261221';
    function withSnapshotTitle(src, title) {
      return src.replace(/^## Canonical Project Progress Snapshot.*$/m, `## ${title}`);
    }
    function insertAfterHeading(src, headingRegex, insertLine) {
      const lines = src.split(/\r?\n/);
      let idx = -1;
      for (let i = 0; i < lines.length; i += 1) {
        if (headingRegex.test(lines[i])) { idx = i; break; }
      }
      if (idx < 0) throw new Error('HEADING_NOT_FOUND');
      let at = idx + 1;
      while (at < lines.length && lines[at].trim() === '') at += 1;
      lines.splice(at, 0, insertLine);
      return lines.join('\n');
    }
    const closeoutDupRev = insertAfterHeading(
      withSnapshotTitle(canonical, 'Canonical Project Progress Snapshot — CLOSEOUT'),
      /^## Canonical Project Progress Snapshot — CLOSEOUT/,
      `GOVERNANCE_REVISION = ${REVISION}`,
    );
    const closeoutDupRevResult = verifier.evaluateB6ActiveGovernanceText(closeoutDupRev);
    assert.equal(closeoutDupRevResult.ok, false, 'SNAPSHOT_CLOSEOUT_QUALIFIER_WITH_DUPLICATE_REVISION');
    assert.ok(
      closeoutDupRevResult.reasons.includes('REPEATED_ACTIVE_GOVERNANCE_REVISION')
      || closeoutDupRevResult.reasons.includes('CONTRADICTORY_ACTIVE_AUTHORITY'),
    );

    const supersededDupRev = insertAfterHeading(
      withSnapshotTitle(canonical, 'Canonical Project Progress Snapshot — SUPERSEDED AS ACTIVE AUTHORITY'),
      /^## Canonical Project Progress Snapshot — SUPERSEDED AS ACTIVE AUTHORITY/,
      `GOVERNANCE_REVISION = ${REVISION}`,
    );
    assert.equal(
      verifier.evaluateB6ActiveGovernanceText(supersededDupRev).ok,
      false,
      'SNAPSHOT_SUPERSEDED_QUALIFIER_WITH_DUPLICATE_REVISION',
    );

    const closeoutDupRem = insertAfterHeading(
      withSnapshotTitle(canonical, 'Canonical Project Progress Snapshot — CLOSEOUT'),
      /^## Canonical Project Progress Snapshot — CLOSEOUT/,
      'TECP_OPS_PILOT_001_S2_B6_R9_REMEDIATION_SUB_SLICE_ID = TECP-OPS-PILOT-001-S2-B6-R9-CONSOLIDATED-EIGHT-PATH-SECURITY',
    );
    assert.equal(
      verifier.evaluateB6ActiveGovernanceText(closeoutDupRem).ok,
      false,
      'SNAPSHOT_CLOSEOUT_QUALIFIER_WITH_DUPLICATE_REMEDIATION',
    );

    const supersededDupRem = insertAfterHeading(
      withSnapshotTitle(canonical, 'Canonical Project Progress Snapshot — SUPERSEDED AS ACTIVE AUTHORITY'),
      /^## Canonical Project Progress Snapshot — SUPERSEDED AS ACTIVE AUTHORITY/,
      'TECP_OPS_PILOT_001_S2_B6_R9_REMEDIATION_SUB_SLICE_ID = TECP-OPS-PILOT-001-S2-B6-R9-CONSOLIDATED-EIGHT-PATH-SECURITY',
    );
    assert.equal(
      verifier.evaluateB6ActiveGovernanceText(supersededDupRem).ok,
      false,
      'SNAPSHOT_SUPERSEDED_QUALIFIER_WITH_DUPLICATE_REMEDIATION',
    );
  });

});

  it('Phase B sessionRef must not be replaced by sessionRefCommitment after Phase A', () => {
    const producer = readFileSync(new URL('../src/disposableOpsPilotDbHarness.js', import.meta.url), 'utf8');
    // Defect class: follow-up sessionRef overwritten with phaseA.sessionRefCommitment breaks samePrivateBinding.
    assert.equal(producer.includes('sessionRef: phaseAStaged && phaseA.sessionRefCommitment'), false);
    assert.equal(producer.includes('sessionRef: phaseAStaged && phaseA.sessionRefCommitment ? phaseA.sessionRefCommitment'), false);
    // Commitment retained on its own field; private sessionRef prefers pendingSqlPhase.sessionRef.
    assert.equal(producer.includes('sessionRefCommitment: phaseAStaged && typeof phaseA.sessionRefCommitment'), true);
    assert.equal(producer.includes('pendingSqlPhase.sessionRef'), true);
  });

  it('Phase B signing-body transfer exports signing-body only; lifecycle witnesses are not Runtime transfer products', () => {
    const runtime = readFileSync(new URL('../src/b6OwnerAuthorizedDisposableMutationRuntime.js', import.meta.url), 'utf8');
    // Accepted Owner-lifecycle-observer contract: transfer carries dossier + signing-body only.
    // Protected cleanup-receipt / lifecycle-observation are Owner-workflow products, not Runtime transfer writes.
    assert.equal(runtime.includes("protectedPath(transferRoot, attested.record.attemptId, 'signing-body.json')"), true);
    assert.equal(runtime.includes('Lifecycle witness filenames are not Runtime transfer products'), true);
    assert.equal(runtime.includes("protectedPath(transferRoot, attested.record.attemptId, 'cleanup-receipt.json')"), false);
    assert.equal(runtime.includes("protectedPath(transferRoot, attested.record.attemptId, 'lifecycle-observation.json')"), false);
    assert.equal(runtime.includes("source: 'LIFECYCLE_OWNER'"), true);
    assert.equal(runtime.includes('const signatureOpenAt = Math.trunc(statSync(signingPath).mtimeMs)'), false);
    assert.equal(runtime.includes('PROTECTED_OWNER_SIGNATURE_ACTIVATION_ORIGIN'), true);
    assert.equal(runtime.includes('S2_B6_PROTECTED_OWNER_SIGNATURE_ACTIVATION_V1'), true);
  });

  it('finalize rejects commitment-as-sessionRef against sqlPhase jtiSha256 sessionRef', async () => {
    const suite = await import('../src/b6OwnerAuthorizedDisposableMutationRuntime.js');
    const { createHash } = await import('node:crypto');
    const jtiSha = 'ab'.repeat(32);
    const commitment = createHash('sha256').update(jtiSha, 'utf8').digest('hex');
    const sqlPhase = {
      ok: true,
      acceptanceClass: 'SQL_PHASE_ACCEPTANCE',
      attemptId: 'b6p1g4-fixture',
      sessionRef: jtiSha,
      operationPlanSha256: 'cd'.repeat(32),
      cases: [],
    };
    const lifecycleCommitment = {
      ok: true,
      acceptanceKind: suite.B6_LIFECYCLE_ACCEPTANCE,
      source: 'LIFECYCLE_OWNER',
      producer: 'BOUNDARY_OR_LIFECYCLE',
      clientEndValidated: true,
      stopValidated: true,
      cleanupValidated: true,
      attemptId: 'b6p1g4-fixture',
      sessionRef: commitment,
      operationPlanSha256: 'cd'.repeat(32),
    };
    const mismatch = suite.finalizeB6AuthenticAggregate(sqlPhase, lifecycleCommitment);
    assert.equal(mismatch.ok, false);
    assert.ok(mismatch.reasons.includes('ATTEMPT_SESSION_PLAN_MISMATCH'));
    const lifecycleMatched = { ...lifecycleCommitment, sessionRef: jtiSha };
    const matched = suite.finalizeB6AuthenticAggregate(sqlPhase, lifecycleMatched);
    // Still non-authentic without producer latches / cases — but must NOT be ATTEMPT_SESSION_PLAN_MISMATCH.
    assert.equal(matched.ok, false);
    assert.equal(matched.reasons.includes('ATTEMPT_SESSION_PLAN_MISMATCH'), false);
  });

describe('PR355 final evidence-contract independent proof negatives', () => {
  it('fails closed on incorrect context classification identity revision and outcome', async () => {
    const { readFileSync } = await import('node:fs');
    const verifier = await import('../scripts/s2Tier3OwnerCapabilityVerifier.js');
    const localRule = readFileSync(new URL('../../.cursor/rules/titangold-current-active-work.mdc', import.meta.url), 'utf8');
    const expectation = classifyLocalRule02Context(localRule);
    assert.notEqual(expectation.context, 'REJECT');
    const governance = verifier.readActualB6Rule02Governance();
    assertReaderMatchesIndependentExpectation(governance, expectation);

    // Incorrect identity: reader digest/blob must not be accepted when forced off independent pins.
    assert.throws(() => {
      assertReaderMatchesIndependentExpectation(
        { ...governance, digest: '00'.repeat(32), blob: '0'.repeat(40) },
        expectation,
      );
    });

    // Incorrect revision against independently established expectation.
    assert.throws(() => {
      assertReaderMatchesIndependentExpectation(
        { ...governance, governanceRevision: 'OPS_PILOT_001_S2_B6_R9_WRONG_REVISION_FOR_NEGATIVE_PROOF' },
        expectation,
      );
    });

    // Incorrect governance outcome against independently established expectation.
    assert.throws(() => {
      assertReaderMatchesIndependentExpectation(
        {
          ...governance,
          ok: !expectation.expectedOk,
          reasons: expectation.expectedOk ? ['FORCED_NEGATIVE_OUTCOME'] : governance.reasons,
        },
        expectation,
      );
    });

    // Unknown/modified local bytes classify to REJECT before reader.
    const unknown = classifyLocalRule02Context(`${localRule}\n<!-- evidence-contract-unknown-marker -->\n`);
    assert.equal(unknown.context, 'REJECT');
    assert.throws(() => {
      assertReaderMatchesIndependentExpectation(governance, unknown);
    });

    // Canonical fixture identity remains exact PR369 pins; one-byte mutation rejects.
    const { execFileSync } = await import('node:child_process');
    const { existsSync } = await import('node:fs');
    const canonical = resolveTrustedRule02FixtureText(readFileSync, execFileSync, existsSync);
    assert.equal(createHash('sha256').update(canonical, 'utf8').digest('hex'), '8d99d6ab21ee0e24f5929473d8257776bfd3c730cd4c14b213f062a7adfb4649');
    assert.equal(gitBlobSha40FromText(canonical), 'c09d8377515c402625f8cd58491a385f5b5efb2c');
    assert.throws(() => assertCanonicalRule02FixtureBytes(`${canonical}x`));
    assert.equal(verifier.B6_CANONICAL_GOVERNANCE_REVISION, 'OPS_PILOT_001_S2_B6_CANONICAL_RETENTION_RECOVERY_GOVERNANCE_20261221');
    assert.equal(governance.effectiveLiveEligibility, expectation.context === 'EXPECTED_OK' && OPS_PILOT_B6_LIVE_ELIGIBILITY === true);
  });
});

describe('PR361 residual D07-D09 scenario discriminators', () => {
  it('does not invent missing scenario decisions and rejects P-only seals for R B S', async () => {
    const harness = await import('../src/disposableOpsPilotDbHarness.js');
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../src/disposableOpsPilotDbHarness.js', import.meta.url), 'utf8');
    assert.equal(source.includes("|| 'DENY_REPLAY'"), false);
    assert.equal(source.includes("|| 'ROLLBACK_OBSERVED'"), false);
    assert.equal(source.includes("|| 'DENY_STOP_OR_REVOCATION'"), false);
    const missing = harness.projectOwnedScenarioDecision(null);
    assert.equal(missing.decision, null);
    assert.equal(missing.outcomeMissing, true);
    assert.equal(missing.invented, false);
    assert.equal(missing.testOnlyAcceptance, false);
    const observed = harness.projectOwnedScenarioDecision({ ok: false, decision: 'DENY_REPLAY' });
    assert.equal(observed.decision, 'DENY_REPLAY');
    assert.equal(observed.outcomeMissing, false);
    const pOnly = harness.acceptOwnedScenarioEvidence('R_REPLAY', [{ scenarioId: 'P_BIND_RELEASE' }]);
    assert.equal(pOnly.decision, 'DENY_P_ONLY_SEAL');
    assert.equal(harness.acceptOwnedScenarioEvidence('B_ROLLBACK', [{ scenarioId: 'P_BIND_RELEASE' }]).decision, 'DENY_P_ONLY_SEAL');
    assert.equal(harness.acceptOwnedScenarioEvidence('S_STOP', [{ scenarioId: 'P_BIND_RELEASE' }]).decision, 'DENY_P_ONLY_SEAL');
    assert.equal(harness.acceptOwnedScenarioEvidence('S_REVOKE', [{ scenarioId: 'P_BIND_RELEASE' }]).decision, 'DENY_P_ONLY_SEAL');
    const present = harness.acceptOwnedScenarioEvidence('R_REPLAY', [
      { scenarioId: 'P_BIND_RELEASE' },
      { scenarioId: 'R_REPLAY' },
    ]);
    assert.equal(present.decision, 'SCENARIO_PRESENT_NOT_ACCEPTANCE');
    assert.equal(present.testOnlyAcceptance, false);
    assert.equal(present.acceptanceChannel, 'SCENARIO');
  });
});


describe('S03_ACCEPT_OWNED_DISCRIMINATORS_F_G', () => {
  it('F: five production-shared routes mint private observations through owned executors', async () => {
    const boundary = await import('../src/authorityControlledOperationalDispatchBoundary.js');
    const src = await import('node:fs').then((fs) => fs.readFileSync(new URL('../src/authorityControlledOperationalDispatchBoundary.js', import.meta.url), 'utf8'));
    assert.equal(typeof boundary.mintPrivateRoleObservationReceipt, 'undefined');
    assert.equal(src.includes('mintOwnedExecutorObservation'), true);
    assert.equal(src.includes("scenarioId: 'P_BIND_RELEASE'"), true);
    assert.equal(src.includes("scenarioId: 'R_REPLAY'"), true);
    assert.equal(src.includes("scenarioId: 'B_ROLLBACK'"), true);
    assert.equal(src.includes("scenarioId: 'S_STOP'"), true);
    assert.equal(src.includes("scenarioId: 'S_REVOKE'"), true);
    assert.equal(src.includes('bindCommitted'), true);
    assert.equal(src.includes('r1SeedCommitted'), true);
    assert.equal(src.includes('emergencyStopTriggered'), true);
    assert.equal(src.includes('subsequentDenialViaCanonicalEnforcement'), true);
  });

  it('G: fixtures and wiring without OWNED_PRIVATE_PRODUCER do not accept', async () => {
    const harness = await import('../src/disposableOpsPilotDbHarness.js');
    const denied = harness.acceptOwnedScenarioEvidence('R_REPLAY', [{
      scenarioId: 'R_REPLAY',
      fixtureClass: 'FIXTURE_STRUCTURAL',
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      observationDigest: 'aa'.repeat(32),
      authorityConsumptionSha256: 'bb'.repeat(32),
      roleObservations: { observationStatus: 'OBSERVED' },
    }], { authorityReceiptCommitment: 'bb'.repeat(32) });
    assert.equal(denied.ok, false);
    assert.equal(denied.productionAcceptance, false);
  });

  it('L: missing terminal outcomes remain non-accepting through projection', async () => {
    const harness = await import('../src/disposableOpsPilotDbHarness.js');
    const projected = harness.projectOwnedScenarioDecision(null);
    assert.equal(projected.ok, false);
    assert.equal(projected.outcomeMissing, true);
    assert.equal(projected.decision, null);
  });
});



describe('PR361_FINAL_F01_HARNESS_CUSTODY', () => {
  it('rejects caller provenance callbacks and Sets for productionAcceptance', async () => {
    const harness = await import('../src/disposableOpsPilotDbHarness.js');
    const commitment = 'ab'.repeat(32);
    const record = {
      scenarioId: 'P_BIND_RELEASE',
      authorityConsumptionSha256: commitment,
      producerProvenanceClass: 'OWNED_PRIVATE_PRODUCER',
      observationDigest: 'cd'.repeat(32),
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      roleObservations: { observationStatus: 'OBSERVED' },
    };
    const viaCb = harness.acceptOwnedScenarioEvidence('P_BIND_RELEASE', [record], {
      authorityReceiptCommitment: commitment,
      wasIssuedOwnedAuthorityCommitment: () => true,
    });
    assert.equal(viaCb.productionAcceptance, false);
    const viaSet = harness.acceptOwnedScenarioEvidence('P_BIND_RELEASE', [record], {
      authorityReceiptCommitment: commitment,
      issuedAuthorityCommitments: new Set([commitment]),
    });
    assert.equal(viaSet.productionAcceptance, false);
    const plain = harness.acceptOwnedScenarioEvidence('P_BIND_RELEASE', [record], {
      authorityReceiptCommitment: commitment,
    });
    assert.equal(plain.productionAcceptance, false);
  });
});


describe('Integrator F02 observation contract counterexamples', () => {
  it('denies mutationAttempted=false, incoherent txn, bad digest/status, unrelated denial, numeric outerJti', async () => {
    const runtime = await import('../src/b6OwnerAuthorizedDisposableMutationRuntime.js');
    const baseRb = {
      schemaVersion: 'B6_SCENARIO_OBSERVATION_V1',
      attestationRole: 'S2_B6_SCENARIO_EVIDENCE_ATTESTATION',
      programId: 'B6_OFFLINE_HARNESS_PROGRAM',
      closeoutSetId: 'B6_OFFLINE_HARNESS_CLOSEOUT',
      scenarioId: 'B_ROLLBACK',
      programRole: 'B',
      attemptId: 'attempt-1',
      sessionRefCommitment: 'a'.repeat(64),
      operationPlanSha256: 'b'.repeat(64),
      canonicalMainSha: '86c6803e991080f89a019ad1d4ba39e032eb325b',
      rule02Blob: 'c09d8377515c402625f8cd58491a385f5b5efb2c',
      rule02Digest: '8d99d6ab21ee0e24f5929473d8257776bfd3c730cd4c14b213f062a7adfb4649',
      governanceRevision: 'OPS_PILOT_001_S2_B6_CANONICAL_RETENTION_RECOVERY_GOVERNANCE_20261221',
      authenticLiveAcceptance: false,
      grantsAuthority: false,
      authorityConsumptionCommitment: 'c'.repeat(64),
      lifecycleTerminalReason: 'OWNED_DOMAIN_ATTESTATION_COMPLETE',
      producerModule: 'authorityControlledOperationalDispatchBoundary',
      observationSchemaVersion: 'B6_ROLE_OBS_V1',
      observationStatus: 'OBSERVED',
      mutationAttempted: true,
      mutationCompletedEvidence: true,
      intendedPostMutationFailure: true,
      helperReturned: true,
      boundedRollbackObserved: true,
      reconciliationIdentityExact: true,
      commitResponse: 'FAILED',
      rollbackResponse: 'OK',
      classifiedOutcome: 'ROLLBACK_OBSERVED',
    };
    const valid = runtime.validateRoleObservations('B_ROLLBACK', baseRb);
    assert.equal(valid.ok, true);
    const c1 = runtime.validateRoleObservations('B_ROLLBACK', { ...baseRb, mutationAttempted: false });
    assert.equal(c1.ok, false);
    const c2 = runtime.validateRoleObservations('B_ROLLBACK', {
      ...baseRb,
      commitResponse: 'OK',
      rollbackResponse: 'NOT_ATTEMPTED',
      classifiedOutcome: 'ROLLBACK_OBSERVED',
    });
    assert.equal(c2.ok, false);
    const c3 = runtime.validateRoleObservations('B_ROLLBACK', {
      ...baseRb,
      operationPlanSha256: 'not-a-digest',
      observationStatus: 'BOGUS',
    });
    assert.equal(c3.ok, false);
    const baseRev = {
      ...baseRb,
      scenarioId: 'S_REVOKE',
      programRole: 'S_REVOKE',
      capabilityIdSeparated: true,
      ownedDurableRevokeTxn: true,
      revocationCommitted: true,
      independentRevocationReconcile: true,
      subsequentDenialViaCanonicalEnforcement: true,
      terminalized: true,
      denialReason: 'SUBSEQUENT_MUTATION_DENIED',
      outerJtiSelected: 'd'.repeat(64),
      registryOnlyConsumeAsSoleProof: false,
    };
    // strip rollback-only fields
    delete baseRev.mutationAttempted;
    delete baseRev.mutationCompletedEvidence;
    delete baseRev.intendedPostMutationFailure;
    delete baseRev.helperReturned;
    delete baseRev.boundedRollbackObserved;
    delete baseRev.reconciliationIdentityExact;
    delete baseRev.commitResponse;
    delete baseRev.rollbackResponse;
    delete baseRev.classifiedOutcome;
    const c4 = runtime.validateRoleObservations('S_REVOKE', { ...baseRev, denialReason: 'UNRELATED_DENIAL' });
    assert.equal(c4.ok, false);
    assert.ok(c4.reasons.includes('DENY_ATTRIBUTION'));
    const c5 = runtime.validateRoleObservations('S_REVOKE', { ...baseRev, outerJtiSelected: 123 });
    assert.equal(c5.ok, false);
    assert.ok(c5.reasons.includes('OUTER_JTI_SELECTED_TYPE'));
  });
});


test('B6 live ticket call site requires custodyClass venue repositoryHeadSha (non-authentic)', () => {
  // Legacy-suite non-regression: three inputs still gate the ticket factory under TEST_ONLY.
  // Controlled non-authentic authority; no live grant/JTI/registry consumption.
  const headSha = 'a'.repeat(40);
  const suitePath = OPS_PILOT_APPROVED_TEST_ACTIONS[0];
  __testOnlyResetS2Tier3OwnerCapabilityRegistries();
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' });
  const kid = 's2-b6-ticket-corr-kid';
  __testOnlyRegisterOwnerPublicKeyForVerification(kid, publicPem);
  const deps = __testOnlyCreateS2Tier3OwnerCapabilityVerifierDeps({ nowMs: 1_700_000_000_500 });
  const claims = {
    alg: 'Ed25519',
    capabilityId: 'cap-b6-ticket-corr-1',
    exp: 1_700_000_000_500 + 60_000,
    iss: S2_OWNER_CAPABILITY_ISSUER_SIMIN,
    jti: 'jti-b6-ticket-corr-1',
    kid,
    kind: 'TECP_OPS_S2_TIER3_OWNER_CAPABILITY_V1',
    nbf: 1_700_000_000_000,
    pinnedMainSha: headSha,
    purpose: S2_OWNER_CAPABILITY_PURPOSE_SIMIN,
    repositoryId: 'sepehrraeisi/TitanGold',
    suitePath,
    venue: S2_OWNER_CAPABILITY_VENUE_SIMIN,
  };
  const keyOrder = ['alg','capabilityId','exp','iss','jti','kid','kind','nbf','pinnedMainSha','purpose','repositoryId','suitePath','venue'];
  const parts = [];
  for (const key of keyOrder) {
    const val = claims[key];
    parts.push(typeof val === 'string' ? `"${key}":"${val}"` : `"${key}":${val}`);
  }
  const canonical = `{${parts.join(',')}}`;
  const token = `${Buffer.from(canonical, 'utf8').toString('base64url')}.${sign(null, Buffer.from(canonical, 'utf8'), privateKey).toString('base64url')}`;
  const verified = verifyS2Tier3OwnerCapabilityArtifact(token, {
    purpose: S2_OWNER_CAPABILITY_PURPOSE_SIMIN,
    venue: S2_OWNER_CAPABILITY_VENUE_SIMIN,
    suitePath,
    pinnedMainSha: headSha,
    forbidOfflinePinAsLiveSha: true,
  }, deps);
  assert.equal(verified.ok, true);
  assert.equal(isVerifierIssuedCapabilityProvenance(verified), true);

  const okTicket = createLiveCapabilityGatedOneShotTicket({
    proofClass: 'LIVE_CAPABILITY_GATED_ONESHOT_TICKET',
    verifiedCapability: verified,
    custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
    venue: OPS_PILOT_LIVE_VENUE,
    repositoryHeadSha: headSha,
    suitePath,
    ttlMs: 60_000,
  }, { clock: { now: () => 1 } });
  assert.equal(okTicket.ok, true);
  assert.equal(okTicket.liveSubprocessAuthorized, false);
  assert.equal(okTicket.trustClass, 'TEST_ONLY');

  const missingCustody = createLiveCapabilityGatedOneShotTicket({
    proofClass: 'LIVE_CAPABILITY_GATED_ONESHOT_TICKET',
    verifiedCapability: verified,
    venue: OPS_PILOT_LIVE_VENUE,
    repositoryHeadSha: headSha,
    suitePath,
    ttlMs: 60_000,
  }, { clock: { now: () => 2 } });
  assert.equal(missingCustody.ok, false);
  assert.equal(missingCustody.decision, OPS_PILOT_HARNESS_DECISIONS.DENY_OWNER_CUSTODY_NOT_PROVEN);
  assert.ok((missingCustody.reasons || []).includes('FUNCTIONAL_LAB_CUSTODY_CLASS_REQUIRED'));

  const missingHead = createLiveCapabilityGatedOneShotTicket({
    proofClass: 'LIVE_CAPABILITY_GATED_ONESHOT_TICKET',
    verifiedCapability: verified,
    custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
    venue: OPS_PILOT_LIVE_VENUE,
    suitePath,
    ttlMs: 60_000,
  }, { clock: { now: () => 3 } });
  assert.equal(missingHead.ok, false);

  const badCustody = createLiveCapabilityGatedOneShotTicket({
    proofClass: 'LIVE_CAPABILITY_GATED_ONESHOT_TICKET',
    verifiedCapability: verified,
    custodyClass: 'OHSA_FABRICATED',
    venue: OPS_PILOT_LIVE_VENUE,
    repositoryHeadSha: headSha,
    suitePath,
    ttlMs: 60_000,
  }, { clock: { now: () => 4 } });
  assert.equal(badCustody.ok, false);
  assert.equal(badCustody.decision, OPS_PILOT_HARNESS_DECISIONS.DENY_OWNER_CUSTODY_NOT_PROVEN);

  const badVenue = createLiveCapabilityGatedOneShotTicket({
    proofClass: 'LIVE_CAPABILITY_GATED_ONESHOT_TICKET',
    verifiedCapability: verified,
    custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
    venue: 'WRONG_VENUE',
    repositoryHeadSha: headSha,
    suitePath,
    ttlMs: 60_000,
  }, { clock: { now: () => 5 } });
  assert.equal(badVenue.ok, false);
  assert.equal(badVenue.decision, OPS_PILOT_HARNESS_DECISIONS.DENY_LIVE_VENUE_BINDING);

  const badHead = createLiveCapabilityGatedOneShotTicket({
    proofClass: 'LIVE_CAPABILITY_GATED_ONESHOT_TICKET',
    verifiedCapability: verified,
    custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
    venue: OPS_PILOT_LIVE_VENUE,
    repositoryHeadSha: 'b'.repeat(40),
    suitePath,
    ttlMs: 60_000,
  }, { clock: { now: () => 6 } });
  assert.equal(badHead.ok, false);

  const denyInstalled = createLiveCapabilityGatedOneShotTicket({
    proofClass: 'LIVE_CAPABILITY_GATED_ONESHOT_TICKET',
    verifiedCapability: verified,
    custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
    venue: OPS_PILOT_LIVE_VENUE,
    repositoryHeadSha: headSha,
    suitePath,
    ttlMs: 60_000,
    requireOwnerInstalledTrust: true,
  }, { clock: { now: () => 7 } });
  assert.equal(denyInstalled.ok, false);
  assert.equal(denyInstalled.decision, OPS_PILOT_HARNESS_DECISIONS.DENY_TEST_ONLY_TRUST_FOR_LIVE_SUBPROCESS);

  const harnessSrc = readFileSync(new URL('../src/disposableOpsPilotDbHarness.js', import.meta.url), 'utf8');
  const idx = harnessSrc.indexOf('async function executeB6OwnedLifecycle');
  const slice = harnessSrc.slice(idx, idx + 12000);
  const ticketIdx = slice.indexOf('createLiveCapabilityGatedOneShotTicket({');
  const ticketSlice = slice.slice(ticketIdx, ticketIdx + 900);
  assert.ok(ticketSlice.includes('custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB'));
  assert.ok(ticketSlice.includes('venue: OPS_PILOT_LIVE_VENUE'));
  assert.ok(ticketSlice.includes('repositoryHeadSha: headSha'));
});

test('B6 ticket route: B6-suite three-input ticket call reached under controlled non-authentic authority', () => {
  // Actual B6 ticket route (not legacy-only, not UNKNOWN_FIELD alone, not source-text alone):
  // admitB6 non-consuming + B6-suite/purpose ticket factory with the same three inputs
  // executeB6OwnedLifecycle passes, under TEST_ONLY provenance. No live grant/JTI.
  const headSha = 'a'.repeat(40);
  const suitePath = B6_SUITE_PATH;
  const plan = {
    suitePath,
    repositoryId: 'sepehrraeisi/TitanGold',
    canonicalMainSha: headSha,
    venue: S2_OWNER_CAPABILITY_VENUE_SIMIN,
    exp: 1_700_000_000_500 + 60_000,
    governanceRevision: 'OPS_PILOT_001_S2_B6_CANONICAL_RETENTION_RECOVERY_GOVERNANCE_20261221',
    rule02Blob: 'c09d8377515c402625f8cd58491a385f5b5efb2c',
    rule02Digest: '8d99d6ab21ee0e24f5929473d8257776bfd3c730cd4c14b213f062a7adfb4649',
    attemptId: 'b6-ticket-route-probe',
    operationPlanSha256: 'cd'.repeat(32),
  };
  const b6Claims = {
    purpose: S2_OWNER_CAPABILITY_PURPOSE_B6,
    iss: S2_OWNER_CAPABILITY_ISSUER_B6,
    suitePath,
    repositoryId: plan.repositoryId,
    pinnedMainSha: plan.canonicalMainSha,
    venue: plan.venue,
    capabilityId: 'cap-b6-ticket-route-1',
    jti: 'jti-b6-ticket-route-nonconsume-1',
    exp: plan.exp,
    operationPlanSha256: plan.operationPlanSha256,
  };
  const admission = admitB6NonConsumingCapability({ claims: b6Claims, plan });
  assert.equal(admission.ok, true);
  assert.equal(admission.consumed, false);
  assert.equal(admission.authorizesLifecycle, false);
  assert.equal(admission.authorizesSql, false);

  __testOnlyResetS2Tier3OwnerCapabilityRegistries();
  const verified = __testOnlyMintB6VerifierIssuedCapability({
    purpose: OPS_PILOT_B6_CAPABILITY_PURPOSE,
    suitePath,
    pinnedMainSha: headSha,
    venue: OPS_PILOT_LIVE_VENUE,
    repositoryId: 'sepehrraeisi/TitanGold',
    capabilityId: 'cap-b6-ticket-route-mint-1',
    jti: 'jti-b6-ticket-route-mint-1',
    exp: 1_700_000_000_500 + 60_000,
    operationPlanSha256: plan.operationPlanSha256,
  });
  assert.equal(verified.ok, true);
  assert.equal(isVerifierIssuedCapabilityProvenance(verified), true);
  assert.equal(getVerifierIssuedCapabilityTrustClass(verified), 'TEST_ONLY');

  const lifecycleShapedTicket = createLiveCapabilityGatedOneShotTicket({
    proofClass: 'LIVE_CAPABILITY_GATED_ONESHOT_TICKET',
    verifiedCapability: verified,
    custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
    venue: OPS_PILOT_LIVE_VENUE,
    repositoryHeadSha: headSha,
    suitePath,
    purpose: OPS_PILOT_B6_CAPABILITY_PURPOSE,
    capabilityPurpose: OPS_PILOT_B6_CAPABILITY_PURPOSE,
    ttlMs: 60000,
  }, { clock: { now: () => 11 } });
  assert.equal(lifecycleShapedTicket.ok, true, lifecycleShapedTicket);
  assert.equal(lifecycleShapedTicket.decision, OPS_PILOT_HARNESS_DECISIONS.ALLOW_LIVE_ONESHOT_FROM_VERIFIED_CAPABILITY);
  assert.equal(lifecycleShapedTicket.trustClass, 'TEST_ONLY');
  assert.equal(lifecycleShapedTicket.liveSubprocessAuthorized, false);
  assert.ok(lifecycleShapedTicket.ticket, 'B6 ticket object minted — corrected call reached');
  assert.deepEqual(lifecycleShapedTicket.ticket.approvedActions, Object.freeze([suitePath]));
  assert.equal(lifecycleShapedTicket.ticket.custodyClass, OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB);
  assert.equal(lifecycleShapedTicket.ticket.venue, OPS_PILOT_LIVE_VENUE);
  assert.ok((lifecycleShapedTicket.reasons || []).includes('OFFLINE_AUTH_TICKET_TEST_ONLY_TRUST') ||
    (lifecycleShapedTicket.reasons || []).some((r) => String(r).includes('TEST_ONLY')));

  const liveExecuteDeny = createLiveCapabilityGatedOneShotTicket({
    proofClass: 'LIVE_CAPABILITY_GATED_ONESHOT_TICKET',
    verifiedCapability: verified,
    custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
    venue: OPS_PILOT_LIVE_VENUE,
    repositoryHeadSha: headSha,
    suitePath,
    purpose: OPS_PILOT_B6_CAPABILITY_PURPOSE,
    capabilityPurpose: OPS_PILOT_B6_CAPABILITY_PURPOSE,
    requireOwnerInstalledTrust: true,
    ttlMs: 60000,
  }, { clock: { now: () => 12 } });
  assert.equal(liveExecuteDeny.ok, false);
  assert.equal(liveExecuteDeny.decision, OPS_PILOT_HARNESS_DECISIONS.DENY_TEST_ONLY_TRUST_FOR_LIVE_SUBPROCESS);

  const missingCustody = createLiveCapabilityGatedOneShotTicket({
    proofClass: 'LIVE_CAPABILITY_GATED_ONESHOT_TICKET',
    verifiedCapability: verified,
    venue: OPS_PILOT_LIVE_VENUE,
    repositoryHeadSha: headSha,
    suitePath,
    purpose: OPS_PILOT_B6_CAPABILITY_PURPOSE,
    capabilityPurpose: OPS_PILOT_B6_CAPABILITY_PURPOSE,
    ttlMs: 60000,
  }, { clock: { now: () => 13 } });
  assert.equal(missingCustody.ok, false);
  assert.ok((missingCustody.reasons || []).includes('FUNCTIONAL_LAB_CUSTODY_CLASS_REQUIRED'));

  const missingHead = createLiveCapabilityGatedOneShotTicket({
    proofClass: 'LIVE_CAPABILITY_GATED_ONESHOT_TICKET',
    verifiedCapability: verified,
    custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB,
    venue: OPS_PILOT_LIVE_VENUE,
    suitePath,
    purpose: OPS_PILOT_B6_CAPABILITY_PURPOSE,
    capabilityPurpose: OPS_PILOT_B6_CAPABILITY_PURPOSE,
    ttlMs: 60000,
  }, { clock: { now: () => 14 } });
  assert.equal(missingHead.ok, false);

  const harnessSrc = readFileSync(new URL('../src/disposableOpsPilotDbHarness.js', import.meta.url), 'utf8');
  const idx = harnessSrc.indexOf('async function executeB6OwnedLifecycle');
  const slice = harnessSrc.slice(idx, idx + 12000);
  const ticketIdx = slice.indexOf('createLiveCapabilityGatedOneShotTicket({');
  const ticketSlice = slice.slice(ticketIdx, ticketIdx + 900);
  assert.ok(ticketSlice.includes('custodyClass: OPS_PILOT_LIVE_CUSTODY_CLASS_FUNCTIONAL_LAB'));
  assert.ok(ticketSlice.includes('venue: OPS_PILOT_LIVE_VENUE'));
  assert.ok(ticketSlice.includes('repositoryHeadSha: headSha'));
  assert.ok(ticketSlice.includes('purpose: OPS_PILOT_B6_CAPABILITY_PURPOSE'));
  assert.ok(ticketSlice.includes('requireOwnerInstalledTrust: true'));
});



test('B1 shared Owner signature activation rejects missing/forged activation and enforces shared deadline', async () => {
  const suite = await import('../src/b6OwnerAuthorizedDisposableMutationRuntime.js');
  const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const root = mkdtempSync(join(tmpdir(), 'b1-shared-act-'));
  const attemptId = 'sharedact01attempt';
  const contentSha256 = 'ab'.repeat(32);
  const phaseBDeadlineMs = Date.now() + 120000;
  const openAt = Date.now();
  const windowMs = 30000;
  const deadline = Math.min(phaseBDeadlineMs, openAt + windowMs);
  const good = {
    schemaVersion: suite.PROTECTED_OWNER_SIGNATURE_ACTIVATION_ORIGIN,
    origin: suite.PROTECTED_OWNER_SIGNATURE_ACTIVATION_ORIGIN,
    authoritative: true,
    attemptId,
    contentSha256,
    phaseBDeadlineMs,
    signatureOpenAtMs: openAt,
    signatureWindowMs: windowMs,
    signatureDeadlineMs: deadline,
    activatedAtMs: openAt,
  };
  const missing = suite.readFixtureOwnerSignatureActivation(root, attemptId, contentSha256, phaseBDeadlineMs);
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'ACTIVATION_ABSENT');
  mkdirSync(join(root, attemptId), { recursive: true });
  writeFileSync(join(root, attemptId, 'activation.json'), `${JSON.stringify({ ...good, signatureDeadlineMs: deadline + 1 })}\n`);
  const forged = suite.readFixtureOwnerSignatureActivation(root, attemptId, contentSha256, phaseBDeadlineMs);
  assert.equal(forged.ok, false);
  const root2 = mkdtempSync(join(tmpdir(), 'b1-shared-act-ok-'));
  suite.writeFixtureOwnerSignatureActivation(root2, good);
  const ok = suite.readFixtureOwnerSignatureActivation(root2, attemptId, contentSha256, phaseBDeadlineMs);
  assert.equal(ok.ok, true);
  assert.equal(ok.sharedSignatureDeadlineMs, deadline);
  assert.equal(ok.signatureOpenAtMs, openAt);
  const badBody = suite.readFixtureOwnerSignatureActivation(root2, attemptId, 'cd'.repeat(32), phaseBDeadlineMs);
  assert.equal(badBody.ok, false);
  const formula = suite.assertSharedSignatureActivationFormula(good);
  assert.equal(formula.ok, true);
  assert.equal(suite.assertSharedSignatureActivationFormula({ ...good, signatureWindowMs: 40 }).ok, false);
  const flex = {
    ...good,
    signatureWindowMs: 40,
    signatureDeadlineMs: Math.min(phaseBDeadlineMs, openAt + 40),
  };
  assert.equal(suite.assertSharedSignatureActivationFormula(flex, { fixtureFlexibleWindow: true }).ok, true);
});
