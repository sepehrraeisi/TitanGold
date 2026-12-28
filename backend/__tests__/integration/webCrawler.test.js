import http from 'http';
import { WebCrawlerService } from '../../services/webCrawler.js';

function startFixtureServer({ robotsTxt, pages }) {
    const server = http.createServer((req, res) => {
        const url = req.url || '/';
        if (url === '/robots.txt') {
            res.writeHead(200, { 'Content-Type': 'text/plain' });
            res.end(robotsTxt);
            return;
        }
        const html = pages[url];
        if (!html) {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end('not found');
            return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(html);
    });
    return new Promise((resolve, reject) => {
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            resolve({
                server,
                origin: `http://127.0.0.1:${port}`,
            });
        });
        server.on('error', reject);
    });
}

function closeServer(server) {
    return new Promise((resolve) => {
        if (!server) {
            resolve();
            return;
        }
        server.close(() => resolve());
    });
}

describe('Web Crawler Service Integration Tests', () => {
    let crawler;
    let fixture;

    beforeEach(async () => {
        crawler = new WebCrawlerService();
        fixture = await startFixtureServer({
            robotsTxt: 'User-agent: *\nAllow: /\n',
            pages: {
                '/': '<html><head><title>Fixture Home</title><meta name="description" content="home"></head><body><h1>Hello Fixture</h1><p>Body copy</p><a href="/page2">Next</a></body></html>',
                '/page2': '<html><head><title>Fixture Page 2</title></head><body><h1>Page 2</h1><p>More</p></body></html>',
            },
        });
    });

    afterEach(async () => {
        await crawler.close();
        await closeServer(fixture?.server);
    });

    describe('crawl({ url, config }) API', () => {
        it('returns an array of page results at depth 0', async () => {
            const results = await crawler.crawl({
                url: `${fixture.origin}/`,
                config: { depth: 0 },
            });

            expect(Array.isArray(results)).toBe(true);
            expect(results.length).toBeGreaterThan(0);
            expect(results[0].url).toBe(`${fixture.origin}/`);
            expect(results[0].title).toBe('Fixture Home');
        }, 15000);

        it('respects depth config for shallow crawl', async () => {
            const results = await crawler.crawl({
                url: `${fixture.origin}/`,
                config: { depth: 1, maxPages: 5 },
            });

            expect(Array.isArray(results)).toBe(true);
            expect(results.length).toBeGreaterThan(0);
            expect(results.length).toBeLessThanOrEqual(5);
            expect(results.some((page) => page.url === `${fixture.origin}/page2`)).toBe(true);
        }, 20000);

        it('extracts content using selectors config', async () => {
            const results = await crawler.crawl({
                url: `${fixture.origin}/`,
                config: {
                    depth: 0,
                    selectors: { heading: 'h1', body: 'p' },
                },
            });

            expect(results[0].heading).toBe('Hello Fixture');
            expect(results[0].body).toBe('Body copy');
        }, 15000);

        it('handles unreachable URLs gracefully with skipRobots', async () => {
            const results = await crawler.crawl({
                url: 'http://127.0.0.1:1/',
                config: { depth: 0, skipRobots: true },
            });

            expect(Array.isArray(results)).toBe(true);
            expect(results.length).toBe(0);
        }, 15000);

        it('rejects crawl when robots.txt disallows the start URL', async () => {
            await closeServer(fixture.server);
            fixture = await startFixtureServer({
                robotsTxt: 'User-agent: *\nDisallow: /\n',
                pages: {
                    '/': '<html><head><title>Denied</title></head><body>no</body></html>',
                },
            });

            await expect(
                crawler.crawl({
                    url: `${fixture.origin}/`,
                    config: { depth: 0 },
                }),
            ).rejects.toThrow(/disallowed by robots\.txt/);
        }, 15000);
    });
});
