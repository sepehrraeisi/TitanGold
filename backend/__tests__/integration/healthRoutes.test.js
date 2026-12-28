/**
 * Health routes — unauthenticated status payloads and error/readiness branches.
 * @jest-environment node
 */
import { describe, expect, it } from '@jest/globals';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';
process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://postgres@127.0.0.1:25435/titangold_test?sslmode=disable';
process.env.REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:26381';
process.env.DB_SSL = 'false';

const { default: app } = await import('../../server.js');

describe('health routes', () => {
  it('GET /api/v1/health returns service status payload without auth', async () => {
    const response = await request(app).get('/api/v1/health');
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('ok');
    expect(response.body.service).toBe('titan-backend');
    expect(response.body).toHaveProperty('timestamp');
    expect(response.body).toHaveProperty('uptime');
    expect(response.body.memory).toHaveProperty('unit', 'MB');
  });

  it('GET /api/v1/health/ready returns readiness checks without auth', async () => {
    const response = await request(app).get('/api/v1/health/ready');
    expect([200, 503]).toContain(response.status);
    expect(response.body).toHaveProperty('status');
    expect(response.body.checks).toHaveProperty('database');
    expect(response.body.checks).toHaveProperty('redis');
    expect(response.body.checks).toHaveProperty('runtime_safety');
    expect(response.body.checks.database.status).toEqual(expect.any(String));
  });

  it('GET /api/v1/ready returns the basic health payload from the ready mount', async () => {
    const response = await request(app).get('/api/v1/ready');
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('ok');
    expect(response.body.service).toBe('titan-backend');
  });

  it('GET /api/v1/health/ready fails closed with 503 when runtime is unsafe', async () => {
    const response = await request(app).get('/api/v1/health/ready');
    const runtime = response.body.checks?.runtime_safety;
    if (runtime?.critical) {
      expect(response.status).toBe(503);
      expect(response.body.status).toBe('degraded');
    } else {
      expect([200, 503]).toContain(response.status);
    }
  });

  it('GET /api/v1/health/status returns detailed status payload', async () => {
    const response = await request(app).get('/api/v1/health/status');
    expect(response.status).toBe(200);
    expect(response.body.service).toBe('titan-backend');
    expect(response.body).toHaveProperty('pid');
    expect(response.body).toHaveProperty('database');
    expect(response.body).toHaveProperty('redis');
  });

  it('GET /api/v1/health/does-not-exist returns 404', async () => {
    const response = await request(app).get('/api/v1/health/does-not-exist');
    expect(response.status).toBe(404);
  });
});
