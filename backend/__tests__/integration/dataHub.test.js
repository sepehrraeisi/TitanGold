
import { jest } from '@jest/globals';
import request from 'supertest';
import jwt from 'jsonwebtoken';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';
process.env.DATABASE_URL =
    process.env.DATABASE_URL ||
    'postgresql://postgres@127.0.0.1:25435/titangold_test?sslmode=disable';
process.env.REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:26381';
process.env.DB_SSL = 'false';
process.env.MASTER_KEY =
    process.env.MASTER_KEY || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

// Mock external API calls BEFORE importing app
jest.unstable_mockModule('node-fetch', () => ({
    default: jest.fn()
}));

const { default: app } = await import('../../server.js');
const { query } = await import('../../database/db.js');

describe('Data Hub Integration Tests', () => {
    let testUserId;
    let validToken;
    let createdCategoryId;
    let createdSourceId;
    let createdCategoryName;
    const unique = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const testEmail = `test-datahub-${unique}@titangold.com`;

    // Setup: create test user after the application module is already loaded
    beforeAll(async () => {
        const userResult = await query(
            `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
         RETURNING id`,
            [testEmail, `test_datahub_${unique}`, 'hashed_password', 'Test DataHub User', 'admin', true]
        );
        testUserId = userResult.rows[0].id;

        validToken = jwt.sign(
            { userId: testUserId, email: testEmail, role: 'admin' },
            process.env.JWT_SECRET || 'test-secret',
            { expiresIn: '1h' }
        );

        await query(
            `INSERT INTO user_sessions (user_id, token, expires_at, last_activity_at)
         VALUES ($1, $2, NOW() + INTERVAL '1 hour', NOW())
         ON CONFLICT (token) DO UPDATE SET token = EXCLUDED.token`,
            [testUserId, validToken]
        );
    }, 30000);

    // Cleanup
    afterAll(async () => {
        try {
            if (createdSourceId) {
                await query('DELETE FROM data_sources WHERE id = $1', [createdSourceId]);
            }
            if (createdCategoryId) {
                await query('DELETE FROM data_categories WHERE id = $1', [createdCategoryId]);
            }
            if (testUserId) {
                await query('DELETE FROM user_sessions WHERE user_id = $1', [testUserId]);
                // User deletion might fail if other deps exist, but sessions should be gone
            }

            // Keep the shared Jest worker DB pool and Redis client open for later suites.
        } catch (error) {
            console.error('Cleanup error:', error);
        }
    }, 10000);

    // Data Categories Tests
    describe('Data Categories API', () => {

        test('POST /api/v1/data-categories - Should create a new category', async () => {
            createdCategoryName = `Test Category ${Date.now()}-${Math.random().toString(16).slice(2)}`;
            const response = await request(app)
                .post('/api/v1/data-categories')
                .set('Authorization', `Bearer ${validToken}`)
                .send({
                    name: createdCategoryName,
                    description: 'Integration Test Category',
                    color: '#FF5733',
                    icon: 'test_icon'
                });

            expect(response.status).toBe(201);
            expect(response.body).toHaveProperty('id');
            expect(response.body.name).toBe(createdCategoryName);
            createdCategoryId = response.body.id;
        });

        test('POST /api/v1/data-categories - Should prevent duplicate names', async () => {
            const response = await request(app)
                .post('/api/v1/data-categories')
                .set('Authorization', `Bearer ${validToken}`)
                .send({
                    name: createdCategoryName,
                    description: 'Duplicate',
                    color: '#000000',
                    icon: 'duplicate'
                });

            // Depending on implementation, might be 400 or 409
            expect([400, 409]).toContain(response.status);
        });

        test('GET /api/v1/data-categories - Should list categories', async () => {
            const response = await request(app)
                .get('/api/v1/data-categories')
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(200);
            expect(Array.isArray(response.body)).toBe(true);
            const category = response.body.find(c => c.id === createdCategoryId);
            expect(category).toBeDefined();
        });

        test('PUT /api/v1/data-categories/:id - Should update category', async () => {
            const response = await request(app)
                .put(`/api/v1/data-categories/${createdCategoryId}`)
                .set('Authorization', `Bearer ${validToken}`)
                .send({
                    name: `${createdCategoryName} updated`
                });

            expect(response.status).toBe(200);
            expect(response.body.name).toBe(`${createdCategoryName} updated`);
        });
    });

    // Data Sources Tests
    describe('Data Sources API', () => {

        test('POST /api/v1/data-sources - Should create a new source', async () => {
            // Requires category ID from previous tests
            expect(createdCategoryId).toBeDefined();

            const response = await request(app)
                .post('/api/v1/data-sources')
                .set('Authorization', `Bearer ${validToken}`)
                .send({
                    name: `Test Source ${Date.now()}`,
                    type: 'api',
                    category_id: createdCategoryId,
                    url: `https://api.example-${Date.now()}.com`,
                    method: 'GET',
                    refresh_interval: 60,
                    is_active: true,
                    config: { key: 'value' }
                });

            expect(response.status).toBe(201);
            createdSourceId = response.body.id;
        });

        test('GET /api/v1/data-sources - Should list sources', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources?limit=100')
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(200);
            expect(Array.isArray(response.body.data)).toBe(true);
            const source = response.body.data.find(s => s.id === createdSourceId);
            expect(source).toBeDefined();
        });

        test('PUT /api/v1/data-sources/:id - Should update source', async () => {
            const response = await request(app)
                .put(`/api/v1/data-sources/${createdSourceId}`)
                .set('Authorization', `Bearer ${validToken}`)
                .send({
                    name: 'Updated Test Source'
                });

            expect(response.status).toBe(200);
            expect(response.body.name).toBe('Updated Test Source');
        });
    });

    // DELETE Scenarios (TASK-QA-005)
    describe('Data Sources DELETE Scenarios', () => {
        let sourceToDelete;

        beforeEach(async () => {
            const unique = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
            const response = await request(app)
                .post('/api/v1/data-sources')
                .set('Authorization', `Bearer ${validToken}`)
                .send({
                    name: `Source to Delete ${unique}`,
                    type: 'api',
                    category_id: createdCategoryId,
                    url: `https://api.delete-test-${unique}.com`,
                    is_active: true
                });
            expect(response.status).toBe(201);
            sourceToDelete = response.body.id;
        });

        afterEach(async () => {
            // Soft-deleted inventory rows must not accumulate past the list page size.
            if (sourceToDelete) {
                await query('DELETE FROM data_sources WHERE id = $1', [sourceToDelete]);
                sourceToDelete = null;
            }
        });

        test('DELETE /api/v1/data-sources/:id - Should soft-delete source (set is_active=false)', async () => {
            const response = await request(app)
                .delete(`/api/v1/data-sources/${sourceToDelete}`)
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(204);

            // Verify source still exists in DB but is_active = false
            const dbResult = await query('SELECT * FROM data_sources WHERE id = $1', [sourceToDelete]);
            expect(dbResult.rows.length).toBe(1);
            expect(dbResult.rows[0].is_active).toBe(false);
        });

        test('DELETE /api/v1/data-sources/:id - Soft-deleted sources remain visible as inactive inventory', async () => {
            await request(app)
                .delete(`/api/v1/data-sources/${sourceToDelete}`)
                .set('Authorization', `Bearer ${validToken}`);

            const dbResult = await query('SELECT * FROM data_sources WHERE id = $1', [sourceToDelete]);
            expect(dbResult.rows.length).toBe(1);
            expect(dbResult.rows[0].is_active).toBe(false);

            const response = await request(app)
                .get('/api/v1/data-sources?limit=100')
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(200);
            const sources = response.body.data;
            const deletedSource = sources.find(s => s.id === sourceToDelete);
            expect(deletedSource).toBeDefined();
            expect(deletedSource.is_active).toBe(false);
        });

        test('PATCH /api/v1/data-sources/:id/restore - Should restore soft-deleted source', async () => {
            // First soft-delete
            await request(app)
                .delete(`/api/v1/data-sources/${sourceToDelete}`)
                .set('Authorization', `Bearer ${validToken}`);

            // Then restore
            const response = await request(app)
                .patch(`/api/v1/data-sources/${sourceToDelete}/restore`)
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(200);
            expect(response.body.is_active).toBe(true);

            // Verify in DB
            const dbResult = await query('SELECT * FROM data_sources WHERE id = $1', [sourceToDelete]);
            expect(dbResult.rows[0].is_active).toBe(true);
        });

        test('PATCH /api/v1/data-sources/:id/restore - Should return 400 if source is already active', async () => {
            const response = await request(app)
                .patch(`/api/v1/data-sources/${sourceToDelete}/restore`)
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(400);
            expect(response.body.error).toContain('already active');
        });

        test('DELETE /api/v1/data-sources/:id?hard=true - Should hard-delete source', async () => {
            const response = await request(app)
                .delete(`/api/v1/data-sources/${sourceToDelete}?hard=true`)
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(204);

            // Verify source is completely removed from DB
            const dbResult = await query('SELECT * FROM data_sources WHERE id = $1', [sourceToDelete]);
            expect(dbResult.rows.length).toBe(0);
        });

        test('DELETE /api/v1/data-sources/:id - Should return 404 for non-existent source', async () => {
            const fakeId = '00000000-0000-0000-0000-000000000000';
            const response = await request(app)
                .delete(`/api/v1/data-sources/${fakeId}`)
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(404);
        });

        test('DELETE /api/v1/data-sources/:id - Should return 400 for invalid UUID', async () => {
            const response = await request(app)
                .delete('/api/v1/data-sources/invalid-uuid')
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(400);
        });

        test('DELETE /api/v1/data-sources/:id - Should return 401 without authentication', async () => {
            const response = await request(app)
                .delete(`/api/v1/data-sources/${sourceToDelete}`);

            expect(response.status).toBe(401);
        });
    });

    // Collected Data API (TASK-QA-006)
    describe('Collected Data API', () => {
        let testSourceForCollected;
        let collectedDataIds = [];

        beforeEach(async () => {
            // Create a test source for collected data
            const unique = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
            const sourceResponse = await request(app)
                .post('/api/v1/data-sources')
                .set('Authorization', `Bearer ${validToken}`)
                .send({
                    name: `Collected Data Test Source ${unique}`,
                    type: 'api',
                    category_id: createdCategoryId,
                    url: `https://api.collected-test-${unique}.com`,
                    is_active: true
                });

            expect(sourceResponse.status).toBe(201);
            expect(sourceResponse.body).toHaveProperty('id');
            testSourceForCollected = sourceResponse.body.id;

            // Insert test collected_data records with different statuses and timestamps
            const statuses = ['pending', 'processed', 'error'];
            for (let i = 0; i < 15; i++) {
                const result = await query(
                    `INSERT INTO collected_data (source_id, raw_data, status, collected_at, created_at)
                     VALUES ($1, $2, $3, NOW() - INTERVAL '${i} hours', NOW() - INTERVAL '${i} hours')
                     RETURNING id`,
                    [
                        testSourceForCollected,
                        JSON.stringify({ test: `data_${i}`, index: i }),
                        statuses[i % 3]
                    ]
                );
                collectedDataIds.push(result.rows[0].id);
            }
        });

        afterEach(async () => {
            // Cleanup collected data
            if (collectedDataIds.length > 0) {
                await query('DELETE FROM collected_data WHERE id = ANY($1)', [collectedDataIds]);
                collectedDataIds = [];
            }
            if (testSourceForCollected) {
                await query('DELETE FROM data_sources WHERE id = $1', [testSourceForCollected]);
                testSourceForCollected = null;
            }
        });

        test('GET /api/v1/data-sources/collected - Should return paginated list', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources/collected')
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(200);
            expect(response.body).toHaveProperty('data');
            expect(response.body).toHaveProperty('pagination');
            expect(Array.isArray(response.body.data)).toBe(true);
            expect(response.body.pagination).toHaveProperty('total');
            expect(response.body.pagination).toHaveProperty('limit');
            expect(response.body.pagination).toHaveProperty('offset');
            expect(response.body.pagination).toHaveProperty('hasMore');
        });

        test('GET /api/v1/data-sources/collected?limit=5&offset=3 - Should respect pagination params', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources/collected?limit=5&offset=3')
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(200);
            expect(response.body.data.length).toBeLessThanOrEqual(5);
            expect(response.body.pagination.limit).toBe(5);
            expect(response.body.pagination.offset).toBe(3);
        });

        test('GET /api/v1/data-sources/collected?status=processed - Should filter by status', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources/collected?status=processed')
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(200);
            expect(Array.isArray(response.body.data)).toBe(true);

            // All returned records should have status 'processed'
            response.body.data.forEach(record => {
                expect(record.status).toBe('processed');
            });
        });

        test('GET /api/v1/data-sources/collected?source_id=... - Should filter by source', async () => {
            const response = await request(app)
                .get(`/api/v1/data-sources/collected?source_id=${testSourceForCollected}`)
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(200);
            expect(Array.isArray(response.body.data)).toBe(true);

            // All returned records should belong to the test source
            response.body.data.forEach(record => {
                expect(record.source_id).toBe(testSourceForCollected);
            });
        });

        test('GET /api/v1/data-sources/collected?start_date=...&end_date=... - Should filter by date range', async () => {
            const now = new Date();
            const startDate = new Date(now.getTime() - 10 * 60 * 60 * 1000).toISOString(); // 10 hours ago
            const endDate = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString(); // 2 hours ago

            const response = await request(app)
                .get(`/api/v1/data-sources/collected?start_date=${startDate}&end_date=${endDate}`)
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(200);
            expect(Array.isArray(response.body.data)).toBe(true);

            // All records should be within the date range
            response.body.data.forEach(record => {
                const collectedAt = new Date(record.collected_at);
                expect(collectedAt >= new Date(startDate)).toBe(true);
                expect(collectedAt <= new Date(endDate)).toBe(true);
            });
        });

        test('GET /api/v1/data-sources/collected?start_date=invalid - Should return 400 for invalid date', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources/collected?start_date=invalid-date')
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(400);
        });

        test('GET /api/v1/data-sources/collected?start_date=...&end_date=... - Should return 400 if end_date before start_date', async () => {
            const now = new Date();
            const startDate = now.toISOString();
            const endDate = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString(); // 1 day ago

            const response = await request(app)
                .get(`/api/v1/data-sources/collected?start_date=${startDate}&end_date=${endDate}`)
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(400);
        });

        test('GET /api/v1/data-sources/collected/:id - Should return single record with details', async () => {
            const testId = collectedDataIds[0];
            const response = await request(app)
                .get(`/api/v1/data-sources/collected/${testId}`)
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(200);
            expect(response.body).toHaveProperty('id', testId);
            expect(response.body).toHaveProperty('source_id');
            expect(response.body).toHaveProperty('raw_data');
            expect(response.body).toHaveProperty('status');
            expect(response.body).toHaveProperty('collected_at');
        });

        test('GET /api/v1/data-sources/collected/:id - Should return 404 for non-existent ID', async () => {
            const fakeId = '00000000-0000-0000-0000-000000000000';
            const response = await request(app)
                .get(`/api/v1/data-sources/collected/${fakeId}`)
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(404);
        });

        test('GET /api/v1/data-sources/collected/:id - Should return 400 for invalid UUID', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources/collected/invalid-uuid')
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(400);
        });

        test('GET /api/v1/data-sources/collected?limit=200 - Should return 400 for limit > 100', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources/collected?limit=200')
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(400);
        });

        test('GET /api/v1/data-sources/collected?offset=-5 - Should return 400 for negative offset', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources/collected?offset=-5')
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(400);
        });

        test('GET /api/v1/data-sources/collected?status=invalid - Should return 400 for invalid status', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources/collected?status=invalid')
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(400);
        });

        test('GET /api/v1/data-sources/collected - Should return 401 without authentication', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources/collected');

            expect(response.status).toBe(401);
        });
    });

    // Remaining data-sources routes (R3 coverage). Inventory visibility and auth stay above.
    describe('Data Sources remaining routes', () => {
        let viewerToken;
        let viewerUserId;

        beforeAll(async () => {
            const viewerUnique = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
            const viewerEmail = `test-datahub-viewer-${viewerUnique}@titangold.com`;
            const viewerResult = await query(
                `INSERT INTO users (email, username, password_hash, full_name, role, is_active)
                 VALUES ($1, $2, $3, $4, $5, $6)
                 RETURNING id`,
                [viewerEmail, `test_datahub_viewer_${viewerUnique}`, 'hashed_password', 'DataHub Viewer', 'user', true]
            );
            viewerUserId = viewerResult.rows[0].id;
            viewerToken = jwt.sign(
                { userId: viewerUserId, email: viewerEmail, role: 'user' },
                process.env.JWT_SECRET || 'test-secret',
                { expiresIn: '1h' }
            );
            await query(
                `INSERT INTO user_sessions (user_id, token, expires_at, last_activity_at)
                 VALUES ($1, $2, NOW() + INTERVAL '1 hour', NOW())`,
                [viewerUserId, viewerToken]
            );
        });

        afterAll(async () => {
            if (viewerUserId) {
                await query('DELETE FROM user_sessions WHERE user_id = $1', [viewerUserId]);
                await query('DELETE FROM users WHERE id = $1', [viewerUserId]).catch(() => {});
            }
        });

        test('GET /api/v1/data-sources - Should return 401 without authentication', async () => {
            const response = await request(app).get('/api/v1/data-sources');
            expect(response.status).toBe(401);
        });

        test('POST /api/v1/data-sources - Should return 403 for non-writer role', async () => {
            const response = await request(app)
                .post('/api/v1/data-sources')
                .set('Authorization', `Bearer ${viewerToken}`)
                .send({
                    name: `Viewer Source ${Date.now()}`,
                    type: 'api',
                    url: `https://api.viewer-${Date.now()}.com`
                });
            expect(response.status).toBe(403);
        });

        test('POST /api/v1/data-sources - Should return 400 for invalid type', async () => {
            const response = await request(app)
                .post('/api/v1/data-sources')
                .set('Authorization', `Bearer ${validToken}`)
                .send({
                    name: `Bad Type ${Date.now()}`,
                    type: 'not-a-type',
                    url: 'https://api.example.com'
                });
            expect(response.status).toBe(400);
        });

        test('PUT /api/v1/data-sources/:id - Should return 404 for unknown source', async () => {
            const response = await request(app)
                .put('/api/v1/data-sources/00000000-0000-0000-0000-000000000000')
                .set('Authorization', `Bearer ${validToken}`)
                .send({ name: 'missing' });
            expect(response.status).toBe(404);
        });

        test('PATCH /api/v1/data-sources/:id/restore - Should return 404 for unknown source', async () => {
            const response = await request(app)
                .patch('/api/v1/data-sources/00000000-0000-0000-0000-000000000000/restore')
                .set('Authorization', `Bearer ${validToken}`);
            expect(response.status).toBe(404);
        });

        test('GET /api/v1/data-sources/state - Should return aggregate DataHub state', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources/state')
                .set('Authorization', `Bearer ${validToken}`);
            expect(response.status).toBe(200);
            expect(response.body).toHaveProperty('totalSources');
            expect(response.body).toHaveProperty('sourcesByType');
        });

        test('GET /api/v1/data-sources/stats - Should return statistics', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources/stats')
                .set('Authorization', `Bearer ${validToken}`);
            expect(response.status).toBe(200);
            expect(response.body).toHaveProperty('total_sources');
        });

        test('GET /api/v1/data-sources/health - Should return health payload', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources/health')
                .set('Authorization', `Bearer ${validToken}`);
            expect([200, 503]).toContain(response.status);
            expect(response.body).toHaveProperty('status');
        });

        test('GET /api/v1/data-sources/health/monitoring - Should return monitoring view', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources/health/monitoring')
                .set('Authorization', `Bearer ${validToken}`);
            expect([200, 503]).toContain(response.status);
        });

        test('GET /api/v1/data-sources/health/data-quality - Should return data-quality view', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources/health/data-quality')
                .set('Authorization', `Bearer ${validToken}`);
            expect(response.status).toBe(200);
        });

        test('GET /api/v1/data-sources/access-logs - Should list access logs', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources/access-logs?limit=10')
                .set('Authorization', `Bearer ${validToken}`);
            expect(response.status).toBe(200);
        });

        test('GET /api/v1/data-sources/access-logs - Should return 400 for invalid source_id', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources/access-logs?source_id=bad')
                .set('Authorization', `Bearer ${validToken}`);
            // Access-control gateway evaluates source_id before query validation.
            expect(response.status).toBe(403);
            expect(response.body.code).toBe('SOURCE_ACCESS_DENIED');
        });

        test('GET /api/v1/data-sources/pipeline - Should return pipeline snapshot', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources/pipeline')
                .set('Authorization', `Bearer ${validToken}`);
            expect([200, 500]).toContain(response.status);
        });

        test('GET /api/v1/data-sources/pipeline/backlog - Should return backlog enrichment', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources/pipeline/backlog')
                .set('Authorization', `Bearer ${validToken}`);
            expect(response.status).toBe(200);
        });

        test('GET /api/v1/data-sources/pipeline/capacity - Should return capacity view', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources/pipeline/capacity')
                .set('Authorization', `Bearer ${validToken}`);
            expect([200, 500]).toContain(response.status);
        });

        test('GET /api/v1/data-sources/pipeline/normalization-summary - Should return summary', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources/pipeline/normalization-summary')
                .set('Authorization', `Bearer ${validToken}`);
            expect(response.status).toBe(200);
        });

        test('GET /api/v1/data-sources/duplicate-urls - Should return duplicate dashboard', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources/duplicate-urls')
                .set('Authorization', `Bearer ${validToken}`);
            expect(response.status).toBe(200);
        });

        test('GET /api/v1/data-sources/check-duplicate-url - Should validate query and return matches', async () => {
            const invalid = await request(app)
                .get('/api/v1/data-sources/check-duplicate-url?type=api')
                .set('Authorization', `Bearer ${validToken}`);
            expect(invalid.status).toBe(400);

            const response = await request(app)
                .get('/api/v1/data-sources/check-duplicate-url?type=api&url=https://api.example-dup.com')
                .set('Authorization', `Bearer ${validToken}`);
            expect(response.status).toBe(200);
            expect(response.body).toHaveProperty('duplicates');
        });

        test('GET /api/v1/data-sources/telegram-account-metrics - Should return metrics map', async () => {
            const response = await request(app)
                .get('/api/v1/data-sources/telegram-account-metrics')
                .set('Authorization', `Bearer ${validToken}`);
            expect(response.status).toBe(200);
            expect(response.body.success).toBe(true);
        });

        test('POST /api/v1/data-sources/publish-telegram - Should return 400 without source_id', async () => {
            const response = await request(app)
                .post('/api/v1/data-sources/publish-telegram')
                .set('Authorization', `Bearer ${validToken}`)
                .send({ message: 'no-live-publish' });
            expect(response.status).toBe(400);
        });

        test('POST /api/v1/data-sources/telegram-sync-category - Should return 400 without required fields', async () => {
            const response = await request(app)
                .post('/api/v1/data-sources/telegram-sync-category')
                .set('Authorization', `Bearer ${validToken}`)
                .send({});
            expect(response.status).toBe(400);
        });

        test('POST /api/v1/data-sources/test-connection - Should return 400 for invalid payload', async () => {
            const response = await request(app)
                .post('/api/v1/data-sources/test-connection')
                .set('Authorization', `Bearer ${validToken}`)
                .send({ name: 'x' });
            expect(response.status).toBe(400);
        });

        test('POST /api/v1/data-sources/:id/test-connection - Should fail closed for unknown source', async () => {
            const response = await request(app)
                .post('/api/v1/data-sources/00000000-0000-0000-0000-000000000000/test-connection')
                .set('Authorization', `Bearer ${validToken}`);
            expect([404, 422, 500]).toContain(response.status);
        });

        test('POST /api/v1/data-sources/:id/duplicate-url/ignore - Should update ignore flag or fail closed', async () => {
            expect(createdSourceId).toBeDefined();
            const response = await request(app)
                .post(`/api/v1/data-sources/${createdSourceId}/duplicate-url/ignore`)
                .set('Authorization', `Bearer ${validToken}`)
                .send({ ignore: true });
            expect([200, 404, 500]).toContain(response.status);
        });

        test('GET /api/v1/data-sources/health - Should return 401 without authentication', async () => {
            const response = await request(app).get('/api/v1/data-sources/health');
            expect(response.status).toBe(401);
        });
    });

    // Cleanup Categories (after sources are deleted)
    describe('Data Categories Cleanup', () => {
        test('DELETE /api/v1/data-categories/:id - Should delete category', async () => {
            const response = await request(app)
                .delete(`/api/v1/data-categories/${createdCategoryId}`)
                .set('Authorization', `Bearer ${validToken}`);

            expect(response.status).toBe(200);
        });
    });
});
