#!/usr/bin/env node
import { coordinatorHandle } from './coordinator.js';
import { brokerRequest } from './brokerClient.js';
import { credentialStatus, launchGovernedLocalAgent, reachAgentCreateBoundary } from './launcher.js';
import { runPreparedSession } from './sessionRunner.js';
import { readActualOsPrincipal } from './osPrincipal.js';
import { probeS5Isolation } from './isolationProbe.js';

const [command, ...rest] = process.argv.slice(2);
const flags = {};
for (let i = 0; i < rest.length; i += 1) {
  if (!rest[i].startsWith('--')) continue;
  flags[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
}

async function main() {
  if (command === 'whoami') {
    process.stdout.write(`${JSON.stringify(readActualOsPrincipal())}\n`);
    return;
  }
  if (command === 'credential-status') {
    process.stdout.write(`${JSON.stringify(credentialStatus())}\n`);
    return;
  }
  if (command === 'startup-preflight') {
    const slot = Number(flags.slot);
    const who = readActualOsPrincipal();
    const credential = credentialStatus();
    const isolation = probeS5Isolation({
      extraDenied: [
        '/var/lib/tecp-s5/authority',
        '/var/lib/tecp-s5/authority/mission-grant.json',
        '/etc/titangold-s5',
        '/etc/titangold-s5/principals.json',
        '/etc/titangold-s5/owner-ed25519.pub.pem',
        '/etc/titangold-s5/kid.txt',
        '/etc/titangold-s5/cursor-api.key',
        ...[1, 2, 3, 4, 5].filter((n) => n !== slot).map((n) => `/var/lib/tecp-s5/home-${n}`),
      ],
    });
    isolation.leaked = (isolation.leaked || []).filter((target) => target !== '/usr/local/sbin/tecp-s5-exec' && target !== '/var/lib/tecp-s5/home-2');
    isolation.ok = isolation.leaked.length === 0 && isolation.snapshotWritable === false && isolation.provisioning === false;
    const boundary = await reachAgentCreateBoundary({
      slot,
      allowOperationalLaunch: flags.operational === true || flags.operational === 'true',
    });
    let broker = { ok: false, code: 'BROKER_NOT_PROBED' };
    try {
      broker = await brokerRequest({ op: 'status', taskId: flags['task-id'] || `s5-preflight-slot-${slot}` });
    } catch (err) {
      broker = { ok: false, code: 'BROKER_UNREACHABLE', message: err.message };
    }
    let binding = { ok: false, code: 'BINDING_NOT_ATTEMPTED' };
    if (boundary.ok && flags['bind-preflight'] === 'true') {
      binding = await brokerRequest({
        op: 'bindAgentId',
        agentId: `preflight-boundary-slot-${slot}-agent`,
        sessionId: `s5-session-${slot}`,
      });
    }
    let claim = { ok: false, code: 'CLAIM_NOT_ATTEMPTED' };
    if (binding.ok && flags['task-id']) {
      claim = await brokerRequest({
        op: 'claim',
        taskId: flags['task-id'],
        sessionId: `s5-session-${slot}`,
        idempotencyKey: `preflight:${slot}:${flags['task-id']}`,
      });
    }
    const result = {
      ok: boundary.ok === true && isolation.ok === true && (flags['bind-preflight'] !== 'true' || (binding.ok === true && claim.ok === true)),
      code: (boundary.ok && isolation.ok && (flags['bind-preflight'] !== 'true' || (binding.ok === true && claim.ok === true)))
        ? 'STARTUP_PREFLIGHT_OK'
        : (!boundary.ok ? (boundary.code || boundary.decision || 'STARTUP_PREFLIGHT_FAILED')
          : (!isolation.ok ? 'ISOLATION_PREFLIGHT_FAILED'
            : (binding.code || claim.code || 'STARTUP_PREFLIGHT_FAILED'))),
      who,
      isolation,
      credential,
      boundary,
      broker,
      binding,
      claim,
      invokedProvider: false,
    };
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (!result.ok) process.exitCode = 2;
    return;
  }
  if (command === 'launch') {
    const result = await launchGovernedLocalAgent({
      slot: Number(flags.slot),
      prompt: flags.prompt || null,
      taskId: flags['task-id'] || null,
      phase: flags.phase || null,
      allowOperationalLaunch: flags['operational'] === true || flags.operational === 'true',
    });
    process.stdout.write(`${JSON.stringify({ ...result, agent: undefined })}\n`);
    if (!result.ok) process.exitCode = 2;
    return;
  }
  if (command === 'run-session') {
    if (flags.prompt) {
      process.stdout.write(`${JSON.stringify({ ok: false, code: 'CALLER_PROMPT_SUBSTITUTION_FORBIDDEN' })}\n`);
      process.exitCode = 2;
      return;
    }
    const result = await runPreparedSession({
      slot: Number(flags.slot),
      taskId: flags['task-id'],
      allowOperationalLaunch: flags['operational'] === true || flags.operational === 'true',
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (!result.ok) process.exitCode = 2;
    return;
  }
  const request = {
    op: command,
    taskId: flags['task-id'],
    sessionId: flags['session-id'],
    idempotencyKey: flags['idempotency-key'],
    fencingToken: flags['fencing-token'],
    agentId: flags['agent-id'],
    outcome: flags.outcome,
    phase: flags.phase,
    groupId: flags['group-id'],
    reason: flags.reason,
  };
  if (process.env.TECP_S5_DIRECT_COORDINATOR === '1') {
    if (process.env.TECP_S5_ISOLATED_TEST !== '1' && process.getuid() !== 0) {
      process.stdout.write(`${JSON.stringify({ ok: false, code: 'DENY_DIRECT_COORDINATOR' })}\n`);
      process.exitCode = 2;
      return;
    }
    const uid = Number(process.env.TECP_S5_PEER_UID || process.getuid());
    const role = process.env.TECP_S5_PEER_ROLE || 'SESSION';
    const result = await coordinatorHandle(request, { uid, role, pid: process.pid });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (!result.ok) process.exitCode = 2;
    return;
  }
  const result = await brokerRequest(request);
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (!result.ok) process.exitCode = 2;
}

main().catch((err) => {
  process.stderr.write(`${err.message}\n`);
  process.exit(1);
});
