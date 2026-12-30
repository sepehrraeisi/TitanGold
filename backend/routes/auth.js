import crypto from 'crypto';
import express from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { query, transaction } from '../database/db.js';
import { authenticate } from '../middleware/auth.js';
import { logger } from '../services/logger.js';
import { validateBody, validateResponse } from '../middleware/validation.js';
import { registerBodySchema, loginBodySchema, authResponseSchema } from '../schemas/authSchemas.js';
import { toPublicAuthUser } from '../utils/authPublicUser.js';

const router = express.Router();

const LOGIN_FAILURE = 'Invalid credentials';

function logLoginRejection(reason, username) {
  logger.warn('Login rejected', {
    category: 'auth_login',
    reason,
    identifierLength: String(username || '').length,
  });
}

const issueJwt = (payload, expiresIn) => {
  const jti = crypto.randomUUID();
  return jwt.sign(
    { ...payload, jti },
    process.env.JWT_SECRET,
    { expiresIn }
  );
};

// Generate JWT token
const generateToken = (userId, sessionId) => {
  const payload = { userId };
  if (sessionId) payload.sid = sessionId;
  return issueJwt(
    payload,
    process.env.JWT_EXPIRES_IN || '7d'
  );
};

// Generate refresh token
const generateRefreshToken = (userId, sessionId) => {
  const payload = { userId, type: 'refresh' };
  if (sessionId) payload.sid = sessionId;
  return issueJwt(
    payload,
    process.env.REFRESH_TOKEN_EXPIRES_IN || '30d'
  );
};

async function persistNewSession({ userId, req, ttlMs }) {
  const sessionId = crypto.randomUUID();
  const token = generateToken(userId, sessionId);
  const refreshToken = generateRefreshToken(userId, sessionId);
  const expiresAt = new Date(Date.now() + ttlMs);
  await query(
    `INSERT INTO user_sessions (id, user_id, token, refresh_token, expires_at, ip_address, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [sessionId, userId, token, refreshToken, expiresAt, req.ip, req.headers['user-agent']]
  );
  return { token, refreshToken, sessionId };
}

// ============================================================================
// REGISTER
// ============================================================================

router.post('/register', validateBody(registerBodySchema), validateResponse(authResponseSchema), async (req, res) => {
  try {
    const { email, username, password, full_name } = req.validatedBody;

    // Check if user exists
    const existingUser = await query(
      'SELECT id FROM users WHERE email = $1 OR username = $2',
      [email, username]
    );

    if (existingUser.rows.length > 0) {
      return res.status(400).json({ error: 'User already exists' });
    }

    // Hash password
    const passwordHash = await bcrypt.hash(password, 10);

    // Create user and initial settings in transaction
    const result = await transaction(async (client) => {
      // Insert user
      const userResult = await client.query(
        `INSERT INTO users (email, username, password_hash, full_name)
         VALUES ($1, $2, $3, $4)
         RETURNING id, email, username, full_name, role, created_at`,
        [email, username, passwordHash, full_name || username]
      );

      const user = userResult.rows[0];

      // Create default settings
      await client.query(
        `INSERT INTO user_settings (user_id) VALUES ($1)`,
        [user.id]
      );

      // Create default portfolio
      await client.query(
        `INSERT INTO portfolios (user_id, name, is_main, base_currency)
         VALUES ($1, $2, TRUE, 'USD')`,
        [user.id, 'Main Portfolio']
      );

      return user;
    });

    const { token, refreshToken } = await persistNewSession({
      userId: result.id,
      req,
      ttlMs: 7 * 24 * 60 * 60 * 1000,
    });

    res.status(201).json({
      user: toPublicAuthUser(result),
      token,
      refreshToken
    });
  } catch (error) {
    logger.error('Registration error:', error);
    res.status(500).json({ error: 'Failed to register user' });
  }
});

// ============================================================================
// LOGIN
// ============================================================================

router.post('/login', validateBody(loginBodySchema), validateResponse(authResponseSchema), async (req, res) => {
  try {
    const { username, password } = req.validatedBody;

    // Find user by username or email
    const userResult = await query(
      `SELECT id, email, username, full_name, password_hash, role, created_at, is_active
       FROM users 
       WHERE (username = $1 OR email = $1)`,
      [username]
    );

    if (userResult.rows.length === 0) {
      logLoginRejection('user_not_found', username);
      return res.status(401).json({ error: LOGIN_FAILURE });
    }

    const user = userResult.rows[0];

    if (user.is_active === false) {
      logLoginRejection('account_disabled', username);
      return res.status(401).json({ error: LOGIN_FAILURE });
    }

    if (!user.password_hash) {
      logLoginRejection('unsupported_hash', username);
      return res.status(401).json({ error: LOGIN_FAILURE });
    }

    if (!process.env.JWT_SECRET) {
      logger.error('Login blocked: auth_secret_missing', { category: 'auth_login' });
      return res.status(503).json({ error: 'Authentication temporarily unavailable' });
    }

    // Verify password
    const isValidPassword = await bcrypt.compare(password, user.password_hash);
    if (!isValidPassword) {
      logLoginRejection('password_mismatch', username);
      return res.status(401).json({ error: LOGIN_FAILURE });
    }

    const { token, refreshToken } = await persistNewSession({
      userId: user.id,
      req,
      ttlMs: 30 * 24 * 60 * 60 * 1000,
    });

    // Update last login
    await query(
      'UPDATE users SET last_login_at = NOW() WHERE id = $1',
      [user.id]
    );

    res.json({
      user: toPublicAuthUser(user),
      token,
      refreshToken
    });
  } catch (error) {
    logger.error('Login error:', error);
    res.status(500).json({ error: 'Failed to login' });
  }
});

// ============================================================================
// LOGOUT
// ============================================================================

router.post('/logout', async (req, res) => {
  try {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) {
      return res.status(401).json({ error: 'No token provided', code: 'UNAUTHENTICATED' });
    }

    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch (error) {
      if (error.name === 'TokenExpiredError') {
        return res.status(401).json({ error: 'Token expired', code: 'TOKEN_EXPIRED' });
      }
      return res.status(401).json({ error: 'Invalid token', code: 'INVALID_TOKEN' });
    }

    const userId = decoded.userId || decoded.id;
    if (!userId) {
      return res.status(401).json({ error: 'Invalid token', code: 'INVALID_TOKEN' });
    }

    const userResult = await query(
      'SELECT id, is_active FROM users WHERE id = $1 LIMIT 1',
      [userId],
    );
    if (userResult.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid token', code: 'USER_NOT_FOUND' });
    }
    if (!userResult.rows[0].is_active) {
      return res.status(403).json({ error: 'Account is disabled', code: 'USER_DISABLED' });
    }

    if (decoded.sid) {
      await query(
        'DELETE FROM user_sessions WHERE id = $1 AND user_id = $2',
        [decoded.sid, userResult.rows[0].id],
      );
    } else {
      await query(
        'DELETE FROM user_sessions WHERE token = $1 AND user_id = $2',
        [token, userResult.rows[0].id],
      );
    }

    res.json({ message: 'Logged out successfully' });
  } catch (error) {
    logger.error('Logout error:', error);
    res.status(500).json({ error: 'Logout failed' });
  }
});

// ============================================================================
// REFRESH TOKEN
// ============================================================================

router.post('/refresh', async (req, res) => {
  try {
    const { refreshToken } = req.body;

    if (!refreshToken) {
      return res.status(400).json({ error: 'Refresh token required' });
    }

    // Verify refresh token
    const decoded = jwt.verify(refreshToken, process.env.JWT_SECRET);

    if (decoded.type !== 'refresh') {
      return res.status(400).json({ error: 'Invalid token type' });
    }

    const decodedUserId = decoded.userId || decoded.id;
    if (!decodedUserId) {
      return res.status(401).json({ error: 'Invalid refresh token' });
    }

    const rotated = await transaction(async (client) => {
      const sessionResult = await client.query(
        `SELECT id, user_id, expires_at
         FROM user_sessions
         WHERE refresh_token = $1
         FOR UPDATE`,
        [refreshToken]
      );

      if (sessionResult.rows.length === 0) {
        return { ok: false };
      }

      const session = sessionResult.rows[0];
      if (String(session.user_id) !== String(decodedUserId)) {
        return { ok: false };
      }
      if (decoded.sid && String(session.id) !== String(decoded.sid)) {
        return { ok: false };
      }
      if (!session.expires_at || new Date(session.expires_at).getTime() <= Date.now()) {
        return { ok: false };
      }

      const userResult = await client.query(
        'SELECT id, is_active FROM users WHERE id = $1 LIMIT 1',
        [session.user_id]
      );
      if (userResult.rows.length === 0 || userResult.rows[0].is_active === false) {
        return { ok: false };
      }

      const newToken = generateToken(session.user_id, session.id);
      const newRefreshToken = generateRefreshToken(session.user_id, session.id);
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      const updateResult = await client.query(
        `UPDATE user_sessions
         SET token = $1, refresh_token = $2, expires_at = $3, last_activity_at = NOW()
         WHERE refresh_token = $4 AND expires_at > NOW()
         RETURNING user_id`,
        [newToken, newRefreshToken, expiresAt, refreshToken]
      );
      if (updateResult.rows.length === 0) {
        return { ok: false };
      }
      return { ok: true, token: newToken, refreshToken: newRefreshToken };
    });

    if (!rotated.ok) {
      return res.status(401).json({ error: 'Invalid refresh token' });
    }

    res.json({
      token: rotated.token,
      refreshToken: rotated.refreshToken
    });
  } catch (error) {
    logger.error('Refresh token error:', error);
    res.status(401).json({ error: 'Token refresh failed' });
  }
});

// ============================================================================
// GET CURRENT USER
// ============================================================================

router.get('/me', authenticate, async (req, res) => {
  try {
    const result = await query(
      `SELECT u.id, u.email, u.username, u.full_name, u.phone, u.avatar_url, 
              u.role, u.created_at, u.last_login_at,
              s.theme, s.language, s.currency
       FROM users u
       LEFT JOIN user_settings s ON u.id = s.user_id
       WHERE u.id = $1`,
      [req.user.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const { getCapabilitiesForRole } = await import('../services/capabilities.js');
    res.json({
      ...result.rows[0],
      capabilities: getCapabilitiesForRole(result.rows[0].role),
    });
  } catch (error) {
    logger.error('Get current user error:', error);
    res.status(500).json({ error: 'Failed to get user' });
  }
});

router.get('/capabilities', authenticate, async (req, res) => {
  const { getCapabilitiesForRole } = await import('../services/capabilities.js');
  res.json({
    role: req.user.role,
    capabilities: getCapabilitiesForRole(req.user.role),
  });
});

export default router;
