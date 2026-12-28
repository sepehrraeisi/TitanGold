import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../../server.js';
import { query } from '../../database/db.js';

describe('Topic Routing Integration Tests', () => {
    let adminUserId;
    let authToken;
    let createdRuleId = null;
    const unique = `${Date.now()}-${Math.random().toString(16).slice(2)}`;

    beforeAll(async () => {
        const userResult = await query(
            `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
             RETURNING id, role`,
            [`topic-routing-${unique}@titangold.test`, `topic_routing_${unique}`, 'hashed_password', 'Topic Routing Admin', 'admin', true]
        );
        adminUserId = userResult.rows[0].id;
        authToken = jwt.sign(
            { userId: adminUserId, email: `topic-routing-${unique}@titangold.test`, role: 'admin' },
            process.env.JWT_SECRET || 'test-secret',
            { expiresIn: '1h' }
        );
        await query(
            `INSERT INTO user_sessions (user_id, token, expires_at, last_activity_at)
             VALUES ($1, $2, NOW() + INTERVAL '1 hour', NOW())
             ON CONFLICT (token) DO UPDATE SET token = EXCLUDED.token`,
            [adminUserId, authToken]
        );
    });

    afterAll(async () => {
        if (createdRuleId) {
            await query('DELETE FROM topic_routing_rules WHERE id = $1', [createdRuleId]);
        }
        if (adminUserId) {
            await query('DELETE FROM user_sessions WHERE user_id = $1', [adminUserId]);
        }
    });

    describe('Topic Routing Rules CRUD', () => {
        it('should create a new routing rule', async () => {
            const ruleData = {
                name: `Test Bitcoin Routing ${unique}`,
                keywords: ['bitcoin', 'btc', 'satoshi'],
                agent_key: 'market_intelligence',
                priority: 75
            };

            const res = await request(app)
                .post('/api/v1/topic-routing')
                .set('Authorization', `Bearer ${authToken}`)
                .send(ruleData);

            expect(res.status).toBe(201);
            expect(res.body.rule).toBeDefined();
            expect(res.body.rule.name).toBe(ruleData.name);
            expect(res.body.rule.keywords).toEqual(ruleData.keywords);
            createdRuleId = res.body.rule.id;
        });

        it('should list all routing rules', async () => {
            const res = await request(app)
                .get('/api/v1/topic-routing')
                .set('Authorization', `Bearer ${authToken}`);

            expect(res.status).toBe(200);
            expect(res.body.rules).toBeDefined();
            expect(Array.isArray(res.body.rules)).toBe(true);
            expect(res.body.rules.length).toBeGreaterThan(0);
        });

        it('should update a routing rule', async () => {
            const updates = {
                priority: 150,
                keywords: ['bitcoin', 'btc', 'satoshi', 'nakamoto']
            };

            const res = await request(app)
                .put(`/api/v1/topic-routing/${createdRuleId}`)
                .set('Authorization', `Bearer ${authToken}`)
                .send(updates);

            expect(res.status).toBe(200);
            expect(res.body.rule.priority).toBe(150);
            expect(res.body.rule.keywords).toEqual(updates.keywords);
        });

        it('should validate required fields on create', async () => {
            const res = await request(app)
                .post('/api/v1/topic-routing')
                .set('Authorization', `Bearer ${authToken}`)
                .send({ name: 'Incomplete Rule' });

            expect(res.status).toBe(400);
        });

        it('should delete a routing rule', async () => {
            const res = await request(app)
                .delete(`/api/v1/topic-routing/${createdRuleId}`)
                .set('Authorization', `Bearer ${authToken}`);

            expect(res.status).toBe(200);
            createdRuleId = null;
        });

        it('should return 404 for non-existent rule', async () => {
            const res = await request(app)
                .get('/api/v1/topic-routing/00000000-0000-0000-0000-000000000000')
                .set('Authorization', `Bearer ${authToken}`);

            expect(res.status).toBe(404);
        });
    });

    describe('Topic Routing Logs', () => {
        it('should retrieve routing logs', async () => {
            const res = await request(app)
                .get('/api/v1/topic-routing/logs?limit=10')
                .set('Authorization', `Bearer ${authToken}`);

            expect(res.status).toBe(200);
            expect(res.body.logs).toBeDefined();
            expect(Array.isArray(res.body.logs)).toBe(true);
            expect(res.body.total).toBeDefined();
            expect(res.body.limit).toBe(10);
        });

        it('should support pagination in logs', async () => {
            const res = await request(app)
                .get('/api/v1/topic-routing/logs?limit=5&offset=5')
                .set('Authorization', `Bearer ${authToken}`);

            expect(res.status).toBe(200);
            expect(res.body.limit).toBe(5);
            expect(res.body.offset).toBe(5);
        });
    });

    describe('Authentication', () => {
        it('should require authentication for all endpoints', async () => {
            const res = await request(app).get('/api/v1/topic-routing');
            expect(res.status).toBe(401);
        });
    });
});
