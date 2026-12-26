/**
 * Immutable operational session instruction.
 * Bound to task identity, expected result, grant, and mailbox body hash.
 * Does not confer Owner authority.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { s5RuntimePaths } from './osPrincipal.js';
import { isLiveRestrictedSession, readInheritedRootFd } from './sessionAuthority.js';

export const SESSION_INSTRUCTION_KIND = 'TECP_S5_SESSION_INSTRUCTION_V1';
export const E2E_EXPECTED_PATH = 's5-ops/e2e-001.txt';

function sha256Text(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function canonicalInstruction(fields) {
  return {
    kind: SESSION_INSTRUCTION_KIND,
    taskId: fields.taskId,
    goal: fields.goal,
    repository: fields.repository,
    baseSha: fields.baseSha,
    fileAllowlist: [...fields.fileAllowlist].sort(),
    expectedResult: fields.expectedResult,
    mailboxBodySha256: fields.mailboxBodySha256,
    grantJti: fields.grantJti || null,
  };
}

export function instructionDigest(fields) {
  return sha256Text(JSON.stringify(canonicalInstruction(fields)));
}

export function expectedResultForTask(taskId, expectedResult) {
  if (expectedResult && typeof expectedResult === 'object') return expectedResult;
  if (taskId === 'tecp-s5-e2e-001') {
    return { kind: 'NON_EMPTY_FILE_MUTATION', path: E2E_EXPECTED_PATH };
  }
  return null;
}

export function validateExpectedResult(taskId, expectedResult, fileAllowlist = []) {
  const resolved = expectedResultForTask(taskId, expectedResult);
  if (!resolved || resolved.kind !== 'NON_EMPTY_FILE_MUTATION' || typeof resolved.path !== 'string') {
    return { ok: false, code: 'EXPECTED_RESULT_REQUIRED' };
  }
  const logical = resolved.path.replace(/^.*FILE:/, '');
  if (!logical || logical.includes('..') || path.isAbsolute(logical)) {
    return { ok: false, code: 'EXPECTED_RESULT_PATH_INVALID' };
  }
  const allow = new Set((fileAllowlist || []).map((item) => String(item).replace(/^.*FILE:/, '')));
  if (allow.size > 0 && !allow.has(logical) && ![...allow].some((item) => item.endsWith(logical) || logical.endsWith(item))) {
    return { ok: false, code: 'EXPECTED_RESULT_OUT_OF_SCOPE' };
  }
  return { ok: true, expectedResult: { kind: 'NON_EMPTY_FILE_MUTATION', path: logical } };
}

export function buildSessionInstruction({
  taskId,
  goal,
  repository = 'sepehrraeisi/TitanGold',
  baseSha,
  fileAllowlist,
  expectedResult,
  mailboxBodySha256,
  grantJti = null,
} = {}) {
  if (!taskId || !goal || !baseSha || !Array.isArray(fileAllowlist) || fileAllowlist.length === 0) {
    return { ok: false, code: 'SESSION_INSTRUCTION_INCOMPLETE' };
  }
  const expected = validateExpectedResult(taskId, expectedResult, fileAllowlist);
  if (!expected.ok) return expected;
  if (!mailboxBodySha256 || !/^[0-9a-f]{64}$/.test(mailboxBodySha256)) {
    return { ok: false, code: 'MAILBOX_BODY_HASH_REQUIRED' };
  }
  const fields = canonicalInstruction({
    taskId,
    goal,
    repository,
    baseSha,
    fileAllowlist,
    expectedResult: expected.expectedResult,
    mailboxBodySha256,
    grantJti,
  });
  const digest = instructionDigest(fields);
  return {
    ok: true,
    instruction: Object.freeze({ ...fields, digest }),
  };
}

export function instructionPrompt(instruction) {
  return [
    `Task ID: ${instruction.taskId}`,
    `Goal: ${instruction.goal}`,
    `Repository: ${instruction.repository}`,
    `Baseline: ${instruction.baseSha}`,
    `Exact file allowlist: ${instruction.fileAllowlist.join(', ')}`,
    `Expected result: ${instruction.expectedResult.kind} ${instruction.expectedResult.path}`,
    `Instruction digest: ${instruction.digest}`,
    'Mutate only the allowlisted path. Do not substitute this instruction.',
  ].join('\n');
}

export function sessionInstructionPath(taskId, paths = s5RuntimePaths()) {
  return path.join(paths.sessionInstructionDir, `${taskId}.json`);
}

export function writeSessionInstruction(instruction, paths = s5RuntimePaths()) {
  if (!instruction || instruction.kind !== SESSION_INSTRUCTION_KIND || !instruction.taskId) {
    return { ok: false, code: 'SESSION_INSTRUCTION_INVALID' };
  }
  mkdirSync(paths.sessionInstructionDir, { recursive: true, mode: 0o700 });
  const filePath = sessionInstructionPath(instruction.taskId, paths);
  const payload = `${JSON.stringify(instruction, null, 2)}\n`;
  if (existsSync(filePath)) {
    const existing = JSON.parse(readFileSync(filePath, 'utf8'));
    if (existing.digest !== instruction.digest) {
      return { ok: false, code: 'SESSION_INSTRUCTION_IMMUTABLE_MISMATCH' };
    }
    return { ok: true, code: 'OK', filePath, instruction: existing };
  }
  writeFileSync(filePath, payload, { mode: 0o600 });
  return { ok: true, code: 'OK', filePath, instruction };
}

export function readSessionInstructionFile(taskId, paths = s5RuntimePaths()) {
  const filePath = sessionInstructionPath(taskId, paths);
  if (!existsSync(filePath)) return { ok: false, code: 'SESSION_INSTRUCTION_MISSING' };
  try {
    return { ok: true, instruction: JSON.parse(readFileSync(filePath, 'utf8')), filePath };
  } catch {
    return { ok: false, code: 'SESSION_INSTRUCTION_MALFORMED' };
  }
}

export function verifySessionInstruction(instruction, expected = {}) {
  if (!instruction || instruction.kind !== SESSION_INSTRUCTION_KIND) {
    return { ok: false, code: 'SESSION_INSTRUCTION_INVALID' };
  }
  const rebuilt = buildSessionInstruction(instruction);
  if (!rebuilt.ok) return rebuilt;
  if (instruction.digest !== rebuilt.instruction.digest) {
    return { ok: false, code: 'SESSION_INSTRUCTION_DIGEST_MISMATCH' };
  }
  if (expected.taskId && instruction.taskId !== expected.taskId) {
    return { ok: false, code: 'SESSION_INSTRUCTION_TASK_MISMATCH' };
  }
  if (expected.grantJti && instruction.grantJti && instruction.grantJti !== expected.grantJti) {
    return { ok: false, code: 'SESSION_INSTRUCTION_GRANT_MISMATCH' };
  }
  if (expected.digest && instruction.digest !== expected.digest) {
    return { ok: false, code: 'SESSION_INSTRUCTION_DIGEST_MISMATCH' };
  }
  return { ok: true, instruction, prompt: instructionPrompt(instruction) };
}

export function loadSessionInstruction({ taskId } = {}) {
  if (isLiveRestrictedSession() || process.env.TECP_S5_INSTRUCTION_FD) {
    const loaded = readInheritedRootFd('TECP_S5_INSTRUCTION_FD');
    if (!loaded.ok) return { ok: false, code: loaded.code || 'SESSION_INSTRUCTION_FD_REQUIRED' };
    try {
      return verifySessionInstruction(JSON.parse(loaded.text), { taskId });
    } catch {
      return { ok: false, code: 'SESSION_INSTRUCTION_MALFORMED' };
    }
  }
  if (process.env.TECP_S5_ISOLATED_TEST === '1' && taskId) {
    const loaded = readSessionInstructionFile(taskId);
    if (!loaded.ok) return loaded;
    return verifySessionInstruction(loaded.instruction, { taskId });
  }
  return { ok: false, code: 'SESSION_INSTRUCTION_FD_REQUIRED' };
}
