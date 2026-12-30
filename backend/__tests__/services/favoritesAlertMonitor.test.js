/**
 * R3 coverage: favoritesAlertMonitor. MEXC HTTP is mocked; start() uses null prices.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, jest } from '@jest/globals';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';
process.env.DB_SSL = process.env.DB_SSL || 'false';

const axiosGet = jest.fn();
jest.unstable_mockModule('axios', () => ({
  default: { get: axiosGet },
}));

const { query } = await import('../../database/db.js');
const { default: favoritesAlertMonitor } = await import('../../services/favoritesAlertMonitor.js');

const unique = `r3e-fam-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const assetId = `R3A${unique.replace(/[^A-Z0-9]/gi, '').slice(-8).toUpperCase()}USDT`;
let userId;
let favoriteId;
let alertId;
let belowAlertId;
let inflightChecks = 0;
const originalCheckAlerts = favoritesAlertMonitor.checkAlerts.bind(favoritesAlertMonitor);
favoritesAlertMonitor.checkAlerts = async (...args) => {
  inflightChecks += 1;
  try {
    return await originalCheckAlerts(...args);
  } finally {
    inflightChecks -= 1;
  }
};

async function drainMonitorChecks() {
  const deadline = Date.now() + 2000;
  while (inflightChecks > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function reactivateFixtureAlerts() {
  if (!alertId || !belowAlertId) return;
  await query(
    `UPDATE favorite_alerts
        SET is_active = true, triggered_at = NULL, triggered_price = NULL
      WHERE id = ANY($1::int[])`,
    [[alertId, belowAlertId]],
  );
}

describe('favoritesAlertMonitor', () => {
  beforeAll(async () => {
    axiosGet.mockResolvedValue({ data: {} });

    const user = await query(
      `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
       VALUES ($1, $2, 'hash', 'R3E Alert', 'user', true) RETURNING id`,
      [`${unique}@titangold.test`, unique.replace(/-/g, '_').slice(0, 40)],
    );
    userId = user.rows[0].id;

    const favorite = await query(
      `INSERT INTO favorites (user_id, asset_id, symbol, name)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [userId, assetId, assetId, `${unique} asset`],
    );
    favoriteId = favorite.rows[0].id;

    const alert = await query(
      `INSERT INTO favorite_alerts
         (favorite_id, user_id, condition, target_price, is_active, notify_telegram, notify_browser, notify_email)
       VALUES ($1, $2, 'above', 100, true, true, true, true) RETURNING id`,
      [favoriteId, userId],
    );
    alertId = alert.rows[0].id;

    const below = await query(
      `INSERT INTO favorite_alerts
         (favorite_id, user_id, condition, target_price, is_active, notify_telegram, notify_browser, notify_email)
       VALUES ($1, $2, 'below', 50, true, false, false, false) RETURNING id`,
      [favoriteId, userId],
    );
    belowAlertId = below.rows[0].id;
  }, 30000);

  beforeEach(async () => {
    favoritesAlertMonitor.stop();
    await drainMonitorChecks();
    await reactivateFixtureAlerts();
  });

  afterEach(async () => {
    favoritesAlertMonitor.stop();
    await drainMonitorChecks();
  });

  afterAll(async () => {
    try {
      favoritesAlertMonitor.stop();
      await drainMonitorChecks();
      if (userId) {
        await query(`DELETE FROM favorite_alerts WHERE user_id = $1`, [userId]);
        await query(`DELETE FROM favorites WHERE user_id = $1`, [userId]);
        await query(`DELETE FROM notification_history WHERE user_id = $1`, [userId]).catch(() => {});
        await query(`DELETE FROM users WHERE id = $1`, [userId]);
      }
    } catch (error) {
      console.error('alert monitor cleanup', error.message);
    }
  });

  it('evaluates above/below conditions and formats messages', () => {
    expect(favoritesAlertMonitor.shouldTriggerAlert(101, 100, 'above')).toBe(true);
    expect(favoritesAlertMonitor.shouldTriggerAlert(99, 100, 'above')).toBe(false);
    expect(favoritesAlertMonitor.shouldTriggerAlert(40, 50, 'below')).toBe(true);
    expect(favoritesAlertMonitor.shouldTriggerAlert(60, 50, 'below')).toBe(false);
    expect(favoritesAlertMonitor.shouldTriggerAlert(1, 1, 'other')).toBe(false);

    const msg = favoritesAlertMonitor.formatAlertMessage(
      { name: 'Gold', symbol: 'XAU', condition: 'above', target_price: 10 },
      12.5,
    );
    expect(msg).toMatch(/Price Alert Triggered/);
    expect(msg).toMatch(/above/);
  });

  it('starts once, reports stats, and stops', async () => {
    axiosGet.mockResolvedValue({ data: {} });
    favoritesAlertMonitor.start();
    favoritesAlertMonitor.start();
    expect(favoritesAlertMonitor.getStats().isRunning).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 40));
    favoritesAlertMonitor.stop();
    expect(favoritesAlertMonitor.getStats().isRunning).toBe(false);
    favoritesAlertMonitor.stop();
  });

  it('fetches prices, uses cache on failure, and returns null without cache', async () => {
    axiosGet.mockResolvedValueOnce({ data: { lastPrice: '123.4' } });
    expect(await favoritesAlertMonitor.fetchPrice(assetId)).toBe(123.4);

    axiosGet.mockRejectedValueOnce(new Error('mexc down'));
    expect(await favoritesAlertMonitor.fetchPrice(assetId)).toBe(123.4);

    axiosGet.mockResolvedValueOnce({ data: {} });
    expect(await favoritesAlertMonitor.fetchPrice(`${assetId}NONE`)).toBeNull();
  });

  it('checks a specific alert and reports missing or unpriced alerts', async () => {
    axiosGet.mockResolvedValue({ data: { lastPrice: '150' } });
    const hit = await favoritesAlertMonitor.checkSpecificAlert(alertId);
    expect(hit.success).toBe(true);
    expect(hit.shouldTrigger).toBe(true);

    const missing = await favoritesAlertMonitor.checkSpecificAlert(999999991);
    expect(missing.success).toBe(false);

    axiosGet.mockResolvedValue({ data: {} });
    favoritesAlertMonitor.lastCheckedPrices.delete(assetId);
    const unpriced = await favoritesAlertMonitor.checkSpecificAlert(alertId);
    expect(unpriced.success).toBe(false);
  });

  it('triggers unique alerts through notification history without live Telegram', async () => {
    axiosGet.mockResolvedValue({ data: { lastPrice: '200' } });
    await favoritesAlertMonitor.checkAlertsForSymbol(assetId, [
      {
        alert_id: alertId,
        user_id: userId,
        condition: 'above',
        target_price: 100,
        notify_telegram: true,
        notify_browser: true,
        notify_email: true,
        asset_id: assetId,
        symbol: assetId,
        name: `${unique} asset`,
      },
    ]);

    const row = await query(`SELECT is_active, triggered_price FROM favorite_alerts WHERE id = $1`, [alertId]);
    expect(row.rows[0].is_active).toBe(false);

    await favoritesAlertMonitor.triggerAlert(
      {
        alert_id: alertId,
        user_id: userId,
        condition: 'above',
        target_price: 100,
        notify_telegram: false,
        notify_browser: false,
        notify_email: false,
        asset_id: assetId,
        symbol: assetId,
        name: `${unique} asset`,
      },
      200,
    );

    axiosGet.mockResolvedValue({ data: {} });
    await favoritesAlertMonitor.checkAlertsForSymbol(assetId, [
      {
        alert_id: belowAlertId,
        user_id: userId,
        condition: 'below',
        target_price: 50,
        notify_telegram: false,
        notify_browser: false,
        notify_email: false,
        asset_id: assetId,
        symbol: assetId,
        name: `${unique} asset`,
      },
    ]);
  });
});
