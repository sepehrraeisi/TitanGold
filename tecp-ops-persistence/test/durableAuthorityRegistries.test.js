import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  DURABLE_JTI_SQL,
  DURABLE_REGISTRY_DECISIONS,
  createDurableAuthorityRegistries,
  createOfflineTestOnlyDurableRegistryDoubles,
  interpretRegistryResult,
} from '../src/durableAuthorityRegistries.js';

describe('S2 durableAuthorityRegistries Gate C+D offline', () => {
  it('1) offline doubles consume jti once and reject replay', async () => {
    const regs = createOfflineTestOnlyDurableRegistryDoubles();
    assert.equal(regs.durable, false);
    const first = await regs.consumeJti('jti-1', { taskId: 't1' });
    assert.equal(first.ok, true);
    assert.equal(first.durable, false);
    const replay = await regs.consumeJti('jti-1');
    assert.equal(replay.decision, DURABLE_REGISTRY_DECISIONS.DENY_REPLAY);
  });

  it('2) revocation evaluated before consume', async () => {
    const regs = createOfflineTestOnlyDurableRegistryDoubles();
    await regs.revoke('jti-2', 'COMPROMISE');
    const revoked = await regs.isRevoked('jti-2');
    assert.equal(revoked.decision, DURABLE_REGISTRY_DECISIONS.DENY_REVOKED);
    const consume = await regs.consumeJti('jti-2');
    assert.equal(consume.decision, DURABLE_REGISTRY_DECISIONS.DENY_REVOKED);
  });

  it('3) unavailable registry fails closed', async () => {
    const regs = createOfflineTestOnlyDurableRegistryDoubles();
    regs.setAvailable(false);
    assert.equal(
      (await regs.consumeJti('jti-3')).decision,
      DURABLE_REGISTRY_DECISIONS.DENY_UNAVAILABLE,
    );
  });

  it('4) SQL-backed registries deny without db client; reject caller SQL', async () => {
    const dbRegs = createDurableAuthorityRegistries(null, {});
    assert.equal(dbRegs.status, 'DISABLED_WITHOUT_DB_CLIENT');
    assert.equal(
      (await dbRegs.consumeJti('jti-x')).decision,
      DURABLE_REGISTRY_DECISIONS.DENY_DB_NOT_AUTHORIZED,
    );

    const smuggled = createDurableAuthorityRegistries({ query() {} }, {
      sql: 'DROP TABLE tecp_ops_authority_jti_presentation',
    });
    assert.equal(smuggled.status, 'DISABLED_CALLER_SQL');
    assert.equal(
      (await smuggled.consumeJti('jti-y')).decision,
      DURABLE_REGISTRY_DECISIONS.DENY_CALLER_SQL,
    );
  });

  it('5) interpretRegistryResult fail-closed on malformed', () => {
    const bad = interpretRegistryResult(null);
    assert.equal(bad.ok, false);
    assert.equal(bad.decision, DURABLE_REGISTRY_DECISIONS.DENY_DB_ERROR);
  });

  it('6) fixed SQL templates are parameterized and cover jti + revocation', () => {
    assert.match(DURABLE_JTI_SQL.INSERT_PRESENTATION, /\$1/);
    assert.match(DURABLE_JTI_SQL.INSERT_PRESENTATION, /tecp_ops_authority_jti_presentation/);
    assert.match(DURABLE_JTI_SQL.SELECT_REVOKED, /tecp_ops_authority_revocation/);
    assert.match(DURABLE_JTI_SQL.INSERT_REVOCATION, /ON CONFLICT/);
    assert.equal(/;\s*DROP/i.test(DURABLE_JTI_SQL.INSERT_PRESENTATION), false);
  });

  it('7) SQL-backed consume requires owned txn and complete binding', async () => {
    const calls = [];
    const fakeClient = {
      async query(sql, params) {
        calls.push({ sql: String(sql), params });
        if (/pg_current_xact_id_if_assigned/.test(sql)) {
          return { rows: [{ in_txn: false, txn_ro: 'off' }], rowCount: 1 };
        }
        if (/tecp\.dlp_write_lease_txn_owner/.test(sql)) {
          return { rows: [{ owned: '' }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    };
    const regs = createDurableAuthorityRegistries(fakeClient, {
      requireOwnedTxn: true,
    });
    assert.equal(regs.status, 'SQL_TEMPLATES_READY_AWAITING_TIER3_EXECUTION');
    const noTxn = await regs.consumeJti('jti-z', {
      principalId: 'p',
      taskId: 't',
      action: 'A',
      resourceType: 'R',
      resourceKey: 'k',
      governanceRevision: 'G',
      issuerId: 'iss',
      audience: 'aud',
    });
    assert.equal(noTxn.decision, DURABLE_REGISTRY_DECISIONS.DENY_NO_TRANSACTION);
  });

  it('8) SQL-backed consume inside owned txn uses INSERT and maps unique conflict', async () => {
    let phase = 0;
    const fakeClient = {
      async query(sql) {
        phase += 1;
        if (/tecp\.dlp_write_lease_txn_owner/.test(sql)) {
          return { rows: [{ owned: 'TECP_DLP_WRITE_LEASE_TXN_OWNER_V1' }], rowCount: 1 };
        }
        if (/pg_current_xact_id_if_assigned/.test(sql)) {
          return { rows: [{ in_txn: true }], rowCount: 1 };
        }
        if (/FROM tecp_ops_authority_revocation/.test(sql)) {
          return { rows: [], rowCount: 0 };
        }
        if (/INSERT INTO tecp_ops_authority_jti_presentation/.test(sql)) {
          if (phase > 6) {
            const err = new Error('duplicate key');
            err.code = '23505';
            throw err;
          }
          return { rows: [{ jti: 'jti-ok' }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    };
    const regs = createDurableAuthorityRegistries(fakeClient, { requireOwnedTxn: true });
    const binding = {
      principalId: 'p',
      taskId: 't',
      action: 'A',
      resourceType: 'R',
      resourceKey: 'k',
      governanceRevision: 'G',
      issuerId: 'iss',
      audience: 'aud',
    };
    const first = await regs.consumeJti('jti-ok', binding);
    assert.equal(first.ok, true);
    assert.equal(first.durable, true);
    const replay = await regs.consumeJti('jti-ok', binding);
    assert.equal(replay.decision, DURABLE_REGISTRY_DECISIONS.DENY_REPLAY);
  });

  it('9) hasPresented polarity does not insert an unused id and DENY_REPLAY means already presented', async () => {
    const regs = createOfflineTestOnlyDurableRegistryDoubles();
    const unused = 'unused-presentation-id';
    const first = await regs.hasPresented(unused);
    assert.equal(first.ok, true);
    assert.equal(first.decision, DURABLE_REGISTRY_DECISIONS.ALLOW);
    assert.equal(first.presented, false);
    assert.equal(first.reasons.includes('NOT_PRESENTED'), true);
    const stillUnused = await regs.hasPresented(unused);
    assert.equal(stillUnused.presented, false);
    assert.equal(stillUnused.reasons.includes('NOT_PRESENTED'), true);
    assert.notEqual(stillUnused.decision, DURABLE_REGISTRY_DECISIONS.DENY_REPLAY);
    const consumed = await regs.consumeJti(unused, { taskId: 't-polarity' });
    assert.equal(consumed.ok, true);
    const presented = await regs.hasPresented(unused);
    assert.equal(presented.ok, false);
    assert.equal(presented.decision, DURABLE_REGISTRY_DECISIONS.DENY_REPLAY);
    assert.equal(presented.reasons.includes('JTI_ALREADY_PRESENTED'), true);
    const consumeAgain = await regs.consumeJti(unused);
    assert.equal(consumeAgain.decision, DURABLE_REGISTRY_DECISIONS.DENY_REPLAY);
  });

  it('10) revoke uses jtiSha256 and does not treat capabilityId as that key', async () => {
    const regs = createOfflineTestOnlyDurableRegistryDoubles();
    const jtiSha256 = 'ab'.repeat(32);
    const capabilityId = 'capability-not-jti-sha256';
    const revoked = await regs.revoke(jtiSha256, 'OWNER_REVOKE');
    assert.equal(revoked.ok, true);
    const byJti = await regs.isRevoked(jtiSha256);
    assert.equal(byJti.decision, DURABLE_REGISTRY_DECISIONS.DENY_REVOKED);
    const byCapability = await regs.isRevoked(capabilityId);
    assert.notEqual(byCapability.decision, DURABLE_REGISTRY_DECISIONS.DENY_REVOKED);
    assert.equal(byCapability.reasons.includes('NOT_REVOKED'), true);
    const consume = await regs.consumeJti(jtiSha256);
    assert.equal(consume.decision, DURABLE_REGISTRY_DECISIONS.DENY_REVOKED);
  });

  it('11) SQL hasPresented on an unused id selects without insert; presented id is DENY_REPLAY', async () => {
    const calls = [];
    const jtiSha256 = 'cd'.repeat(32);
    const capabilityId = 'capability-not-inserted';
    let presented = false;
    const fakeClient = {
      async query(sql, params) {
        const text = String(sql);
        calls.push({ sql: text, params });
        if (/tecp\.dlp_write_lease_txn_owner/.test(text)) {
          return { rows: [{ owned: 'TECP_DLP_WRITE_LEASE_TXN_OWNER_V1' }], rowCount: 1 };
        }
        if (/pg_current_xact_id_if_assigned/.test(text)) {
          return { rows: [{ in_txn: true }], rowCount: 1 };
        }
        if (/FROM tecp_ops_authority_jti_presentation/.test(text)) {
          return presented
            ? { rows: [{ jti: params[0] }], rowCount: 1 }
            : { rows: [], rowCount: 0 };
        }
        if (/INSERT INTO tecp_ops_authority_revocation/.test(text)) {
          assert.equal(params[0], jtiSha256);
          assert.notEqual(params[0], capabilityId);
          return { rows: [{ jti: params[0] }], rowCount: 1 };
        }
        if (/INSERT INTO tecp_ops_authority_jti_presentation/.test(text)) {
          presented = true;
          return { rows: [{ jti: params[0] }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    };
    const regs = createDurableAuthorityRegistries(fakeClient, { requireOwnedTxn: true });
    const unused = await regs.hasPresented(jtiSha256);
    assert.equal(unused.ok, true);
    assert.equal(unused.presented, false);
    assert.equal(unused.reasons.includes('NOT_PRESENTED'), true);
    assert.equal(calls.some((call) => /INSERT INTO tecp_ops_authority_jti_presentation/.test(call.sql)), false);
    presented = true;
    const already = await regs.hasPresented(jtiSha256);
    assert.equal(already.decision, DURABLE_REGISTRY_DECISIONS.DENY_REPLAY);
    assert.equal(already.reasons.includes('JTI_ALREADY_PRESENTED'), true);
    assert.equal(
      calls.filter((call) => /INSERT INTO tecp_ops_authority_jti_presentation/.test(call.sql)).length,
      0,
    );
    const revocation = await regs.revoke(jtiSha256, 'OWNER_REVOKE', {
      governanceRevision: 'OPS_PILOT_001_S2_B6_PR360_REPLAY_REVOCATION_CONTRACT_CORRECTION_20261204',
      issuerId: 'iss',
      audience: 'aud',
    });
    assert.equal(revocation.ok, true);
    assert.equal(
      calls.some((call) => /INSERT INTO tecp_ops_authority_revocation/.test(call.sql) && call.params[0] === jtiSha256),
      true,
    );
  });
});
