/**
 * Agent template behavioral tests. No live network.
 *
 * @jest-environment node
 */

import {
  run,
  getDetails,
  command,
  defaultConfig,
  validateConfig,
  healthCheck,
} from '../../services/agents/_template.js';

describe('agents/_template', () => {
  test('run returns a structured analysis for valid params', async () => {
    const result = await run({
      userId: 'user-1',
      symbol: 'btcusdt',
      timeframe: '1h',
      config: defaultConfig(),
    });
    expect(result.agent_key).toBe('PLACEHOLDER_AGENT_KEY');
    expect(result.symbol).toBe('btcusdt');
    expect(result.signal).toBe('NEUTRAL');
    expect(result._meta.version).toBe('1.0.0');
    expect(result._meta.executionTime).toBeGreaterThanOrEqual(0);
  });

  test('run uses default timeframe and config when omitted', async () => {
    const result = await run({ symbol: 'ETHUSDT' });
    expect(result.timeframe).toBe('1h');
    expect(result.success).not.toBe(false);
  });

  test('run fail-closes on missing params object', async () => {
    const result = await run(undefined);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Parameters object is required/);
  });

  test('run fail-closes on invalid userId, symbol, timeframe, and config', async () => {
    const badUser = await run({ userId: 12, symbol: 'BTCUSDT' });
    expect(badUser.error).toMatch(/userId must be a string/);

    const badSymbolType = await run({ symbol: 99 });
    expect(badSymbolType.error).toMatch(/symbol must be a string/);

    const badSymbolChars = await run({ symbol: 'BTC-USDT' });
    expect(badSymbolChars.error).toMatch(/letters and numbers/);

    const badTf = await run({ symbol: 'BTCUSDT', timeframe: '2h' });
    expect(badTf.error).toMatch(/timeframe must be one of/);

    const badConfig = await run({ symbol: 'BTCUSDT', config: null });
    expect(badConfig.error).toMatch(/config must be an object/);
  });

  test('getDetails returns template metadata', async () => {
    const details = await getDetails({ userId: 'user-1' });
    expect(details.agent_key).toBe('PLACEHOLDER_AGENT_KEY');
    expect(details.status).toBe('active');
    expect(Array.isArray(details.capabilities)).toBe(true);
  });

  test('command handles reset, calibrate, status, and unknown commands', async () => {
    await expect(command({ command: 'reset' })).resolves.toEqual({
      success: true,
      message: 'Agent reset successful',
    });
    await expect(command({ command: 'calibrate' })).resolves.toMatchObject({ success: true });
    await expect(command({ command: 'status' })).resolves.toMatchObject({
      success: true,
      status: 'active',
    });
    const unknown = await command({ command: 'explode' });
    expect(unknown.success).toBe(false);
    expect(unknown.error).toMatch(/Unknown command/);
  });

  test('defaultConfig exposes execution guards', () => {
    const cfg = defaultConfig();
    expect(cfg.enabled).toBe(true);
    expect(cfg.maxRetries).toBe(3);
    expect(cfg.timeout).toBeGreaterThanOrEqual(1000);
  });

  test('validateConfig covers type and range failures', () => {
    expect(validateConfig(null).valid).toBe(false);
    expect(validateConfig('nope').errors).toContain('Config must be an object');

    const enabled = validateConfig({ enabled: 'yes' });
    expect(enabled.errors).toContain('enabled must be a boolean');

    const timeoutType = validateConfig({ timeout: 'fast' });
    expect(timeoutType.errors).toContain('timeout must be a number');

    const timeoutRange = validateConfig({ timeout: 10 });
    expect(timeoutRange.errors[0]).toMatch(/timeout must be between/);

    const retriesType = validateConfig({ maxRetries: 'three' });
    expect(retriesType.errors).toContain('maxRetries must be a number');

    const retriesRange = validateConfig({ maxRetries: 99 });
    expect(retriesRange.errors[0]).toMatch(/maxRetries must be between/);

    expect(validateConfig({ enabled: true, timeout: 5000, maxRetries: 2 }).valid).toBe(true);
  });

  test('healthCheck reports checks and canExecute', async () => {
    const health = await healthCheck();
    expect(['healthy', 'degraded', 'unhealthy']).toContain(health.status);
    expect(health.checks.configValid).toBe(true);
    expect(health.checks.canExecute).toBe(true);
    expect(health.metadata.agent).toBe('PLACEHOLDER_AGENT_KEY');
  });
});
