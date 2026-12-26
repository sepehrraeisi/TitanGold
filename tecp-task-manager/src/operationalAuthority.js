/**
 * Bounded operational authority for live GitHub/Linear mutation.
 * Boolean flags, environment switches, fixture grants, peer UID, and Admin role
 * alone never authorize live mutation.
 */

import { createHash } from 'node:crypto';

export const OPERATIONAL_AUTHORITY_KIND = 'TECP_S5_OPERATIONAL_AUTHORITY_V1';
const AUTHORITY_BRAND = new WeakSet();

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function deny(code, extra = {}) {
  return { ok: false, code, authority: null, ...extra };
}

export function isBrandedOperationalAuthority(value) {
  return Boolean(value && AUTHORITY_BRAND.has(value));
}

export function verifyOperationalAuthority({
  ownerDecision,
  grant,
  task,
  repository = 'sepehrraeisi/TitanGold',
  linearTeamId = null,
  linearProjectId = null,
  installationBaseline = null,
  frozenManifestSha256 = null,
  mailboxReceipt = null,
  liveWriteEnabled = false,
  adminRoleAlone = false,
  peerUid = null,
  env = process.env,
} = {}) {
  if (liveWriteEnabled === true) {
    return deny('BOOLEAN_OR_ENV_LIVE_WRITE_AUTHORITY');
  }
  if (adminRoleAlone === true) {
    return deny('ADMIN_ROLE_ALONE_AS_OWNER_AUTHORITY');
  }
  if (peerUid !== null && peerUid !== undefined && (!ownerDecision || ownerDecision.ok !== true)) {
    return deny('PEERCRED_IS_NOT_OWNER_AUTHORITY');
  }
  if (env && (env.TECP_S5_LIVE_WRITE === '1' || env.TECP_GITHUB_LIVE_WRITE === '1' || env.TECP_LINEAR_LIVE_WRITE === '1')) {
    if (!ownerDecision || ownerDecision.ok !== true) {
      return deny('BOOLEAN_OR_ENV_LIVE_WRITE_AUTHORITY');
    }
  }
  if (!ownerDecision || ownerDecision.ok !== true || !ownerDecision.decisionId) {
    return deny('OWNER_DECISION_REQUIRED');
  }
  if (!grant || grant.ok !== true || grant.valid !== true || !grant.grantId) {
    return deny('EXECUTION_GRANT_REQUIRED');
  }
  if (grant.offlineFixture === true || grant.signed === false) {
    return deny('FIXTURE_GRANT_IS_NOT_LIVE_AUTHORITY');
  }
  if (!task || !task.taskId) {
    return deny('TASK_REQUIRED');
  }
  if (task.pendingOwnerAuthorization === true || !task.ownerAuthorization) {
    return deny('PENDING_OWNER_AUTHORIZATION');
  }
  const expectedRepo = repository || 'sepehrraeisi/TitanGold';
  if ((task.repository || expectedRepo) !== expectedRepo || expectedRepo !== 'sepehrraeisi/TitanGold') {
    return deny('REPOSITORY_BINDING_MISMATCH');
  }
  const team = linearTeamId || env.TECP_LINEAR_TEAM_ID || null;
  const project = linearProjectId || env.TECP_LINEAR_PROJECT_ID || null;
  if (!team || !project) {
    return deny('LINEAR_TEAM_PROJECT_BINDING_REQUIRED');
  }
  if (!installationBaseline || installationBaseline.ok !== true || !installationBaseline.sourceCommitSha) {
    return deny('INSTALLATION_BASELINE_REQUIRED');
  }
  if (!frozenManifestSha256 || typeof frozenManifestSha256 !== 'string' || frozenManifestSha256.length !== 64) {
    return deny('FROZEN_MANIFEST_HASH_REQUIRED');
  }
  if (!mailboxReceipt || !mailboxReceipt.requestId || !mailboxReceipt.bodySha256) {
    return deny('ORIGINATING_MAILBOX_RECEIPT_REQUIRED');
  }
  if (mailboxReceipt.executionAuthorized !== true) {
    return deny('MAILBOX_RECEIPT_NOT_OWNER_AUTHORIZED');
  }
  const authority = {
    kind: OPERATIONAL_AUTHORITY_KIND,
    taskId: task.taskId,
    repository: expectedRepo,
    linearTeamId: team,
    linearProjectId: project,
    grantId: grant.grantId,
    ownerDecisionId: ownerDecision.decisionId,
    mailboxRequestId: mailboxReceipt.requestId,
    mailboxBodySha256: mailboxReceipt.bodySha256,
    githubIssueId: mailboxReceipt.githubIssueId || null,
    installationBaselineSha: installationBaseline.sourceCommitSha,
    frozenManifestSha256,
    bindingDigest: digest({
      taskId: task.taskId,
      grantId: grant.grantId,
      ownerDecisionId: ownerDecision.decisionId,
      mailboxRequestId: mailboxReceipt.requestId,
      frozenManifestSha256,
    }),
  };
  AUTHORITY_BRAND.add(authority);
  return { ok: true, code: 'OPERATIONAL_AUTHORITY_VERIFIED', authority };
}

export function rejectUntrustedCallerWritableAuthority(record) {
  if (!record || record.kind !== OPERATIONAL_AUTHORITY_KIND || !isBrandedOperationalAuthority(record)) {
    return deny('CALLER_WRITABLE_AUTHORIZATION_RECORD_NOT_TRUSTED');
  }
  return { ok: true, code: 'OK' };
}
