/**
 * MEXC verification orchestrator — fake transports only, fail-closed private init.
 * @jest-environment node
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockQuery = jest.fn(async () => ({ rows: [], rowCount: 0 }));
const mockGetConnectionForUser = jest.fn();
const mockLoadEncrypted = jest.fn();
const mockWithDecrypted = jest.fn();
const mockWriteAudit = jest.fn(async () => {});

jest.unstable_mockModule('../../database/db.js', () => ({ query: mockQuery }));
jest.unstable_mockModule('../../services/logger.js', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.unstable_mockModule('../../services/exchangeConnectionService.js', () => ({
  ConnectionServiceError: class ConnectionServiceError extends Error {
    constructor(code, message, httpStatus = 400, extra = {}) {
      super(message);
      this.code = code;
      this.httpStatus = httpStatus;
      this.extra = extra;
    }
  },
  CANONICAL_PROVIDER: 'MEXC',
  getConnectionForUser: mockGetConnectionForUser,
  loadEncryptedMexcRowForVerification: mockLoadEncrypted,
  withDecryptedMexcCredentials: mockWithDecrypted,
  writeConnectionAudit: mockWriteAudit,
}));

delete process.env.CONNECTIONS_PRIVATE_VERIFY_LIVE;
delete process.env.CONNECTIONS_CAPABILITY_VERIFY_LIVE;

const {
  adaptCatalogTransportToWp2a,
  getCheckpointProposal,
  getProbeFailureDisposition,
  isCapabilityVerifyLiveEnabled,
  runMexcVerificationOrchestrator,
} = await import('../../services/connections/mexc/verificationOrchestrator.js');
const { createFakeMexcTransport } = await import(
  '../../services/connections/mexc/probes/fakeTransport.js'
);
const { VERIFICATION_STATE } = await import('../../services/connections/mexc/capabilityIds.js');

const USER_ID = '11111111-1111-4111-8111-111111111111';
const CONNECTION = {
  id: '22222222-2222-4222-8222-222222222222',
  configured: true,
  credentialStatus: 'configured_unverified',
  maskedKeyIdentifier: '****test',
  metadata: {},
};

describe('verificationOrchestrator', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });
    mockGetConnectionForUser.mockResolvedValue(CONNECTION);
    mockLoadEncrypted.mockResolvedValue({ id: CONNECTION.id, user_id: USER_ID });
    mockWithDecrypted.mockImplementation(async (_row, fn) =>
      fn({ apiKey: 'FAKEKEY_mexc_do_not_use', apiSecret: 'FAKESECRET_mexc_do_not_use_0123456789abcdef' }),
    );
    mockWriteAudit.mockResolvedValue(undefined);
  });

  it('keeps live capability verify disabled unless explicitly enabled', () => {
    expect(isCapabilityVerifyLiveEnabled({})).toBe(false);
    expect(isCapabilityVerifyLiveEnabled({ CONNECTIONS_CAPABILITY_VERIFY_LIVE: 'true' })).toBe(true);
    expect(isCapabilityVerifyLiveEnabled({ CONNECTIONS_PRIVATE_VERIFY_LIVE: 'true' })).toBe(true);
  });

  it('adapts catalog transports and returns null when absent', async () => {
    expect(adaptCatalogTransportToWp2a(null)).toBeNull();
    const catalog = jest.fn(async () => ({ ok: true, status: 200, json: { ping: true } }));
    const adapted = adaptCatalogTransportToWp2a(catalog);
    const res = await adapted({ url: 'https://api.mexc.com/api/v3/ping?recvWindow=5000', method: 'GET', headers: {} });
    expect(res.status).toBe(200);
    expect(catalog).toHaveBeenCalled();
  });

  it('classifies global fatal vs wallet domain-local probe failures', () => {
    expect(getProbeFailureDisposition({ capabilityId: 'PRIVATE_AUTH' }, { success: true })).toEqual({
      stop: false,
      reason: null,
    });
    expect(
      getProbeFailureDisposition({ capabilityId: 'PRIVATE_AUTH' }, { success: false, code: 'MEXC_TIMEOUT' }),
    ).toEqual({ stop: true, reason: 'global_fatal' });
    expect(
      getProbeFailureDisposition(
        { capabilityId: 'WALLET_CURRENCY_READ' },
        { success: false, code: 'WALLET_HTML_RESPONSE', verificationState: VERIFICATION_STATE.VERIFICATION_ERROR },
      ),
    ).toEqual({ stop: false, reason: 'domain_local_wallet' });
  });

  it('fails closed for private scopes when the connection is not configured', async () => {
    mockGetConnectionForUser.mockResolvedValue({ configured: false });
    await expect(
      runMexcVerificationOrchestrator({ userId: USER_ID, scope: 'private_read' }),
    ).rejects.toMatchObject({ httpStatus: 404 });
  });

  it('blocks private probes when live verify is off and no fake transport is provided', async () => {
    const result = await runMexcVerificationOrchestrator({
      userId: USER_ID,
      scope: 'all_safe',
      persist: false,
    });
    expect(result.body.code).toBe('CONNECTION_CAPABILITY_VERIFY_NOT_LIVE');
    expect(result.body.decryptCount).toBe(0);
    expect(result.body.realProviderRequestOccurred).toBe(false);
    expect(result.body.realSideEffectsPossible).toBe(false);
    expect(mockWithDecrypted).not.toHaveBeenCalled();
  });

  it('runs public probes through a fake transport and never returns raw payloads', async () => {
    const transport = createFakeMexcTransport('success');
    const result = await runMexcVerificationOrchestrator({
      userId: USER_ID,
      scope: 'public',
      persist: false,
      transport,
    });
    expect(result.httpStatus).toBe(200);
    expect(result.body.success).toBe(true);
    expect(result.body.probeSafeSymbol).toBe('BTCUSDT');
    expect(result.body.realProviderRequestOccurred).toBe(false);
    expect(JSON.stringify(result.body)).not.toMatch(/FAKESECRET/);
    expect(transport.calls.length).toBeGreaterThan(0);
  });

  it('records public probe failures from fake network/timeout transports', async () => {
    const network = await runMexcVerificationOrchestrator({
      userId: USER_ID,
      scope: 'public',
      transport: createFakeMexcTransport('network_error'),
    });
    expect(network.body.success).toBe(false);
    expect(network.body.results.every((r) => r.success === false)).toBe(true);
  });

  it('runs private read probes with fake transport, including permission denial and futures pending without transport', async () => {
    const transport = createFakeMexcTransport('success');
    const ok = await runMexcVerificationOrchestrator({
      userId: USER_ID,
      scope: 'all_safe',
      persist: false,
      transport,
      allowProviderCall: false,
    });
    expect(ok.body.decryptCount).toBe(1);
    expect(ok.body.results.some((r) => r.probeId === 'private_account' && r.success)).toBe(true);
    expect(ok.body.note).toMatch(/No balances/);

    const denied = await runMexcVerificationOrchestrator({
      userId: USER_ID,
      scope: 'private_read',
      persist: false,
      transport: createFakeMexcTransport('permission_denied'),
    });
    expect(denied.body.results.some((r) => r.success === false)).toBe(true);

    const futuresOnly = await runMexcVerificationOrchestrator({
      userId: USER_ID,
      scope: 'private_read',
      persist: false,
      probeIds: ['futures_assets'],
      transport: createFakeMexcTransport('success'),
    });
    expect(futuresOnly.body.results[0].success).toBe(true);
  });

  it('fails closed when a symbol-dependent private probe has no safe public symbol', async () => {
    mockGetConnectionForUser.mockResolvedValue({ ...CONNECTION, metadata: {} });
    const result = await runMexcVerificationOrchestrator({
      userId: USER_ID,
      scope: 'private_read',
      persist: false,
      probeIds: ['spot_open_orders'],
      transport: createFakeMexcTransport('success'),
    });
    expect(result.body.results[0].code).toBe('SAFE_SYMBOL_UNAVAILABLE');
  });

  it('reuses a persisted public probe symbol for symbol-dependent private reads', async () => {
    mockGetConnectionForUser.mockResolvedValue({
      ...CONNECTION,
      metadata: { mexcProbeSafeSymbol: 'ETHUSDT' },
    });
    const result = await runMexcVerificationOrchestrator({
      userId: USER_ID,
      scope: 'private_read',
      persist: false,
      probeIds: ['spot_my_trades'],
      transport: createFakeMexcTransport('success'),
    });
    expect(result.body.results[0].success).toBe(true);
    expect(result.body.results[0].probeSafeSymbol).toBe('ETHUSDT');
  });

  it('persists sanitized capability results only when persist is requested', async () => {
    const result = await runMexcVerificationOrchestrator({
      userId: USER_ID,
      scope: 'public',
      persist: true,
      transport: createFakeMexcTransport('success'),
    });
    expect(result.body.persisted).toBe(true);
    expect(mockQuery).toHaveBeenCalled();
  });

  it('exposes a checkpoint proposal that excludes writes and test orders', () => {
    const proposal = getCheckpointProposal(CONNECTION);
    expect(proposal.proofNoFinancialMutation.testNewOrderIncluded).toBe(false);
    expect(proposal.proofNoFinancialMutation.withdrawalIncluded).toBe(false);
    expect(proposal.userNeedNotPasteSecret).toBe(true);
    expect(proposal.proposedReadOnlyEndpoints.length).toBeGreaterThan(0);
  });
});
