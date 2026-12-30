/**
 * MEXC connection capability summary — fail-closed, no live provider calls.
 * @jest-environment node
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import crypto from 'crypto';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';
process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://postgres@127.0.0.1:25435/titangold_test?sslmode=disable';
process.env.REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:26381';
process.env.DB_SSL = 'false';
process.env.MASTER_KEY =
  process.env.MASTER_KEY || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
delete process.env.CONNECTIONS_PRIVATE_VERIFY_LIVE;
delete process.env.CONNECTIONS_CAPABILITY_VERIFY_LIVE;

const { query } = await import('../../database/db.js');
const { encryptSecret } = await import('../../utils/crypto.js');
const {
  AUTH_STATE,
} = await import('../../services/connections/mexc/capabilityIds.js');
const {
  assertTier4Blocked,
  buildMexcConnectionSummary,
  getRuntimeSideEffectFlags,
  resolveConsumerEligibilityForUser,
} = await import('../../services/connections/mexc/connectionCapabilityService.js');

const SUFFIX = crypto.randomUUID().slice(0, 8);
let userId;
let connectionId;

describe('connectionCapabilityService', () => {
  beforeAll(async () => {
    const user = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, 'hashed', 'Capability Fixture', 'trader', TRUE) RETURNING id`,
      [`mexc-cap-${SUFFIX}@titangold.test`, `mexc_cap_${SUFFIX}`],
    );
    userId = user.rows[0].id;
  }, 30000);

  afterAll(async () => {
    if (connectionId) {
      await query('DELETE FROM mexc_connection_capability_state WHERE connection_id = $1', [connectionId]).catch(
        () => {},
      );
      await query('DELETE FROM exchange_connections WHERE id = $1', [connectionId]).catch(() => {});
    }
    if (userId) {
      await query('DELETE FROM exchange_connections WHERE user_id = $1', [userId]).catch(() => {});
      await query('DELETE FROM users WHERE id = $1', [userId]).catch(() => {});
    }
  });

  it('keeps runtime side effects impossible and blocks every tier-4 operation', () => {
    const flags = getRuntimeSideEffectFlags();
    expect(flags.realSideEffectsAllowed).toBe(false);
    expect(flags.liveImpossible).toBe(true);
    expect(assertTier4Blocked('withdraw')).toMatchObject({
      allowed: false,
      code: 'LIVE_UNAVAILABLE',
      realSideEffectsAllowed: false,
    });
  });

  it('reports not-configured fail-closed summary without inventing private auth', async () => {
    const summary = await buildMexcConnectionSummary(userId);
    expect(summary.connection.configured).toBe(false);
    expect(summary.privateAuthentication.verified).toBe(false);
    expect(summary.privateAuthentication.isConnected).toBe(false);
    expect(summary.overallTruthfulState.code).toBe('not_configured');
    expect(summary.runtime.realSideEffectsAllowed).toBe(false);
    expect(summary.verification.testConnectionAvailable).toBe(false);
    const consumer = resolveConsumerEligibilityForUser(summary, summary.consumers[0]?.consumerId);
    expect(consumer?.consumerId).toBe(summary.consumers[0]?.consumerId);
    expect(resolveConsumerEligibilityForUser(summary, 'missing-consumer')).toBeNull();
  });

  it('treats stored encrypted credentials as configured-unverified until capability-store auth exists', async () => {
    const inserted = await query(
      `INSERT INTO exchange_connections (user_id, exchange, api_key, api_secret, is_active, metadata)
       VALUES ($1, 'MEXC', $2, $3, TRUE, $4::jsonb)
       RETURNING id`,
      [
        userId,
        encryptSecret('FAKEKEY_mexc_do_not_use'),
        encryptSecret('FAKESECRET_mexc_do_not_use_0123456789abcdef'),
        JSON.stringify({
          mexcWalletCurrencyProjection: {
            lastAttemptAt: '2026-01-01T00:00:00.000Z',
            lastAttemptResult: 'verification_error',
            keyGrantEvidence: 'unknown',
          },
          mexcWalletLastProbeEvidence: { testedAt: '2026-01-01T00:00:00.000Z', errorCode: 'WALLET_HTML' },
          mexcWalletDataContract: { dataContractState: 'ready' },
        }),
      ],
    );
    connectionId = inserted.rows[0].id;

    await query(
      `INSERT INTO mexc_connection_capability_state
         (connection_id, owner_id, capability_id, key_grant, verification_state, last_failure_code, sanitized_reason)
       VALUES ($1, $2, 'WALLET_CURRENCY_READ', 'unknown', 'verification_error', 'WALLET_HTML', 'html response')`,
      [connectionId, userId],
    );

    const unverified = await buildMexcConnectionSummary(userId);
    expect(unverified.connection.configured).toBe(true);
    expect(unverified.privateAuthentication.verified).toBe(false);
    expect(unverified.overallTruthfulState.code).toBe('configured_unverified');
    const wallet = unverified.capabilityMatrix.capabilities.find((c) => c.capabilityId === 'WALLET_CURRENCY_READ');
    expect(wallet.lastAttemptResult).toBe('verification_error');

    await query(
      `INSERT INTO mexc_connection_capability_state
         (connection_id, owner_id, capability_id, key_grant, verification_state, last_verified_at)
       VALUES ($1, $2, 'PRIVATE_AUTH', 'granted', 'verified', NOW())
       ON CONFLICT (connection_id, capability_id) DO UPDATE SET verification_state = 'verified'`,
      [connectionId, userId],
    );
    const authed = await buildMexcConnectionSummary(userId);
    expect(authed.privateAuthentication.verified).toBe(true);
    expect(authed.connection.authState).toBe(AUTH_STATE.AUTHENTICATED);
    expect(authed.overallTruthfulState.code).toBe('authenticated_capabilities_partial');
    expect(authed.privateAuthentication.isConnected).toBe(false);
  });

  it('projects secret-reentry and failed credential states without exposing secrets', async () => {
    await query(`DELETE FROM mexc_connection_capability_state WHERE connection_id = $1`, [connectionId]);
    await query(
      `UPDATE exchange_connections
       SET api_key = 'PLAINTEXTKEY', api_secret = 'PLAINTEXTSECRET', metadata = '{}'::jsonb
       WHERE id = $1`,
      [connectionId],
    );
    const reentry = await buildMexcConnectionSummary(userId);
    expect(reentry.connection.secretReentryRequired).toBe(true);
    expect(reentry.connection.authState).toBe(AUTH_STATE.SECRET_REENTRY_REQUIRED);
    expect(JSON.stringify(reentry)).not.toMatch(/PLAINTEXTSECRET/);

    await query(
      `UPDATE exchange_connections
       SET api_key = $2, api_secret = $3, metadata = $4::jsonb
       WHERE id = $1`,
      [
        connectionId,
        encryptSecret('FAKEKEY_mexc_do_not_use'),
        encryptSecret('FAKESECRET_mexc_do_not_use_0123456789abcdef'),
        JSON.stringify({ credentialStatus: 'failed' }),
      ],
    );
    const failed = await buildMexcConnectionSummary(userId);
    expect(failed.connection.authState).toBe(AUTH_STATE.FAILED);

    await query(
      `UPDATE exchange_connections SET metadata = $2::jsonb WHERE id = $1`,
      [connectionId, JSON.stringify({ credentialStatus: 'revoked' })],
    );
    const revoked = await buildMexcConnectionSummary(userId);
    expect(revoked.connection.authState).toBe(AUTH_STATE.REVOKED);
    expect(revoked.overallTruthfulState.code).toBe(AUTH_STATE.REVOKED);
  });
});
