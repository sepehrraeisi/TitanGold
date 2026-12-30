/**
 * MEXC E2E safe transport — fake fetch only, fail-closed URL/method/size rules.
 * @jest-environment node
 */
import { describe, expect, it, jest } from '@jest/globals';
import {
  MexcE2ETransportError,
  buildE2EHttpsUrl,
  buildSafeHttpResponseMeta,
  mexcE2ESafeFetch,
  mexcE2ESafeFetchWalletStream,
} from '../../services/connections/mexc/mexcE2ESafeTransport.js';

function headersFrom(map) {
  return {
    entries: () => Object.entries(map)[Symbol.iterator](),
  };
}

function fakeResponse({
  status = 200,
  headers = { 'content-type': 'application/json' },
  body = '{"ok":true}',
  chunks = null,
  textImpl = null,
  readError = false,
} = {}) {
  const encoded = typeof body === 'string' ? Buffer.from(body) : Buffer.from(body);
  const parts = chunks || [encoded];
  let index = 0;
  return {
    status,
    headers: headersFrom(headers),
    body: {
      getReader: () => ({
        read: async () => {
          if (readError) throw new Error('stream broken');
          if (index >= parts.length) return { done: true, value: undefined };
          const value = parts[index];
          index += 1;
          return { done: false, value };
        },
        cancel: jest.fn(async () => {}),
      }),
    },
    text: textImpl || (async () => (typeof body === 'string' ? body : encoded.toString('utf8'))),
  };
}

const ALLOWED = 'https://api.mexc.com/api/v3/ping';

describe('mexcE2ESafeTransport fail-closed behavior', () => {
  it('rejects non-https, non-allowlisted hosts, credentials, and unsafe pathnames before fetch', async () => {
    const fetchImpl = jest.fn();
    await expect(mexcE2ESafeFetch({ url: 'not-a-url', fetchImpl })).rejects.toMatchObject({
      code: 'MEXC_NETWORK_ERROR',
    });
    await expect(mexcE2ESafeFetch({ url: 'http://api.mexc.com/api/v3/ping', fetchImpl })).rejects.toThrow(
      /HTTPS required/,
    );
    await expect(mexcE2ESafeFetch({ url: 'https://evil.example/api/v3/ping', fetchImpl })).rejects.toThrow(
      /allowlisted/,
    );
    await expect(
      mexcE2ESafeFetch({ url: 'https://user:pass@api.mexc.com/api/v3/ping', fetchImpl }),
    ).rejects.toThrow(/Credentials in URL/);
    expect(fetchImpl).not.toHaveBeenCalled();

    expect(() => buildE2EHttpsUrl('evil.example', '/api/v3/ping')).toThrow(/allowlisted/);
    expect(() => buildE2EHttpsUrl('api.mexc.com', 'api/v3/ping')).toThrow(/Invalid pathname/);
    expect(() => buildE2EHttpsUrl('api.mexc.com', '/https://evil')).toThrow(/User-controlled/);
    expect(() => buildE2EHttpsUrl('api.mexc.com', '/../secret')).toThrow(/User-controlled/);
    expect(buildE2EHttpsUrl('https://contract.mexc.com/', '/api/v1/contract/ping', 'a=1')).toBe(
      'https://contract.mexc.com/api/v1/contract/ping?a=1',
    );
  });

  it('allows only GET and requires a fetch implementation', async () => {
    await expect(
      mexcE2ESafeFetch({ url: ALLOWED, method: 'POST', fetchImpl: jest.fn() }),
    ).rejects.toMatchObject({ code: 'MEXC_RUNTIME_BLOCKED' });
    await expect(mexcE2ESafeFetch({ url: ALLOWED, fetchImpl: null })).rejects.toThrow(
      /fetch implementation unavailable/,
    );
  });

  it('reads bounded JSON via injected fetch and classifies response metadata', async () => {
    const fetchImpl = jest.fn(async () =>
      fakeResponse({
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'content-length': '11',
        },
        body: '{"ok":true}',
      }),
    );
    const result = await mexcE2ESafeFetch({ url: ALLOWED, fetchImpl });
    expect(result.ok).toBe(true);
    expect(result.bodyText).toBe('{"ok":true}');
    expect(result.safeResponseMeta.contentTypeAccepted).toBe(true);
    expect(fetchImpl).toHaveBeenCalledWith(
      ALLOWED,
      expect.objectContaining({ method: 'GET', redirect: 'error' }),
    );

    const meta = buildSafeHttpResponseMeta(
      { status: 503 },
      { 'Content-Type': `${'x'.repeat(140)}/json`, 'Content-Length': 'nope' },
    );
    expect(meta.statusCategory).toBe('5xx');
    expect(meta.sanitizedContentType.endsWith('…')).toBe(true);

    expect(buildSafeHttpResponseMeta({ status: 301 }, {}).statusCategory).toBe('3xx');
    expect(buildSafeHttpResponseMeta({ status: 404 }, {}).statusCategory).toBe('4xx');
    expect(buildSafeHttpResponseMeta({ status: 199 }, {}).statusCategory).toBe('other');
    expect(buildSafeHttpResponseMeta({ status: 'x' }, {}).statusCategory).toBe('unknown');
    expect(buildSafeHttpResponseMeta({ status: 200 }, { 'content-type': '' }).sanitizedContentType).toBeNull();
    expect(buildSafeHttpResponseMeta(null, null).receivedHeaders).toBe(true);
  });

  it('fails closed on oversized, truncated, redirected, timed-out, and aborted requests', async () => {
    await expect(
      mexcE2ESafeFetch({
        url: ALLOWED,
        fetchImpl: async () =>
          fakeResponse({
            headers: { 'content-type': 'application/json', 'content-length': '999999' },
            body: '{}',
          }),
        maxBytes: 16,
      }),
    ).rejects.toMatchObject({ code: 'MEXC_RESPONSE_TOO_LARGE' });

    await expect(
      mexcE2ESafeFetch({
        url: ALLOWED,
        fetchImpl: async () => fakeResponse({ chunks: [Buffer.alloc(32)], body: Buffer.alloc(32) }),
        maxBytes: 8,
      }),
    ).rejects.toMatchObject({ code: 'MEXC_RESPONSE_TOO_LARGE' });

    await expect(
      mexcE2ESafeFetch({
        url: ALLOWED,
        fetchImpl: async () => fakeResponse({ readError: true }),
      }),
    ).rejects.toMatchObject({ code: 'MEXC_RESPONSE_TRUNCATED' });

    const noBody = {
      status: 200,
      headers: headersFrom({ 'content-type': 'application/json' }),
      text: async () => 'x'.repeat(40),
    };
    await expect(
      mexcE2ESafeFetch({ url: ALLOWED, fetchImpl: async () => noBody, maxBytes: 8 }),
    ).rejects.toMatchObject({ code: 'MEXC_RESPONSE_TOO_LARGE' });

    const okText = {
      status: 200,
      headers: headersFrom({ 'content-type': 'application/json' }),
      text: async () => '{"pong":true}',
    };
    const textResult = await mexcE2ESafeFetch({ url: ALLOWED, fetchImpl: async () => okText });
    expect(textResult.bodyText).toBe('{"pong":true}');

    await expect(
      mexcE2ESafeFetch({
        url: ALLOWED,
        fetchImpl: async () => {
          const err = new Error('redirect blocked');
          throw err;
        },
      }),
    ).rejects.toMatchObject({ code: 'MEXC_REDIRECT_BLOCKED' });

    await expect(
      mexcE2ESafeFetch({
        url: ALLOWED,
        timeoutMs: 20,
        fetchImpl: (_url, { signal }) =>
          new Promise((_, reject) => {
            signal.addEventListener('abort', () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          }),
      }),
    ).rejects.toMatchObject({ code: 'MEXC_TIMEOUT' });

    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    await expect(
      mexcE2ESafeFetch({
        url: ALLOWED,
        signal: alreadyAborted.signal,
        fetchImpl: async (_url, { signal }) => {
          if (signal.aborted) {
            const err = new Error('aborted');
            err.name = 'AbortError';
            throw err;
          }
          return fakeResponse();
        },
      }),
    ).rejects.toMatchObject({ code: 'MEXC_TIMEOUT' });

    await expect(
      mexcE2ESafeFetch({
        url: ALLOWED,
        fetchImpl: async () => {
          throw new Error('socket hang up');
        },
      }),
    ).rejects.toMatchObject({ code: 'MEXC_NETWORK_ERROR' });
  });

  it('streams wallet responses with decoded-byte bounds and cancel support', async () => {
    await expect(
      mexcE2ESafeFetchWalletStream({ url: ALLOWED, method: 'PUT', fetchImpl: jest.fn() }),
    ).rejects.toMatchObject({ code: 'MEXC_RUNTIME_BLOCKED' });

    const streamed = await mexcE2ESafeFetchWalletStream({
      url: ALLOWED,
      fetchImpl: async () => fakeResponse({ body: '[{"coin":"USDT"}]' }),
    });
    const chunks = [];
    for await (const chunk of streamed.stream) chunks.push(chunk);
    expect(Buffer.concat(chunks).toString('utf8')).toContain('USDT');
    expect(streamed.streamByteSemantics).toBe('decoded_body_bytes');
    await streamed.cancel();

    await expect(
      mexcE2ESafeFetchWalletStream({
        url: ALLOWED,
        decodedMaxBytes: 4,
        fetchImpl: async () => fakeResponse({ body: '0123456789' }),
      }).then(async (res) => {
        for await (const _chunk of res.stream) {
          /* drain */
        }
      }),
    ).rejects.toMatchObject({ code: 'MEXC_RESPONSE_TOO_LARGE' });

    const textOnly = {
      status: 200,
      headers: headersFrom({ 'content-type': 'application/json' }),
      text: async () => 'abcdef',
    };
    await expect(
      mexcE2ESafeFetchWalletStream({
        url: ALLOWED,
        decodedMaxBytes: 2,
        fetchImpl: async () => textOnly,
      }).then(async (res) => {
        for await (const _chunk of res.stream) {
          /* drain */
        }
      }),
    ).rejects.toMatchObject({ code: 'MEXC_RESPONSE_TOO_LARGE' });

    const textOk = await mexcE2ESafeFetchWalletStream({
      url: ALLOWED,
      fetchImpl: async () => textOnly,
    });
    const textChunks = [];
    for await (const chunk of textOk.stream) textChunks.push(chunk);
    expect(Buffer.concat(textChunks).toString('utf8')).toBe('abcdef');

    await expect(
      mexcE2ESafeFetchWalletStream({
        url: ALLOWED,
        fetchImpl: async () => fakeResponse({ readError: true }),
      }).then(async (res) => {
        for await (const _chunk of res.stream) {
          /* drain */
        }
      }),
    ).rejects.toMatchObject({ code: 'MEXC_RESPONSE_TRUNCATED' });

    await expect(
      mexcE2ESafeFetchWalletStream({
        url: ALLOWED,
        fetchImpl: async () => {
          throw new Error('redirect loop');
        },
      }),
    ).rejects.toBeInstanceOf(MexcE2ETransportError);
  });
});
