import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assertNoRawSecretCanaries,
  projectSanitizedOperationalEvidence,
  sanitizeCliTransportBoundary,
  sanitizeRunnerFailureResult,
  sanitizeRunnerSuccessResult,
} from '../src/sanitizedOperationalEvidence.js';

describe('sanitizedOperationalEvidence', () => {
  it('T16/T32 excludes raw jti and tokens from projection', () => {
    const raw = {
      ok: true,
      jti: 'secret-jti-abc',
      capabilityToken: 'header.payload.sig',
      nested: { password: 'x' },
      jtiSha256: 'safe-hash',
      decision: 'ALLOW',
    };
    const out = projectSanitizedOperationalEvidence(raw);
    const text = JSON.stringify(out);
    assert.equal(text.includes('secret-jti-abc'), false);
    assert.equal(text.includes('header.payload'), false);
    assert.equal(out.jtiSha256, 'safe-hash');
    const canary = assertNoRawSecretCanaries(out, ['secret-jti-abc', 'header.payload']);
    assert.equal(canary.ok, true);
  });

  it('runner sanitizers preserve safe aggregates', () => {
    const ok = sanitizeRunnerSuccessResult({ ok: true, decision: 'ALLOW', sqlSuccessCount: 2 });
    assert.equal(ok.ok, true);
    const fail = sanitizeRunnerFailureResult({ decision: 'DENY' }, new Error('boom'));
    assert.equal(fail.ok, false);
    const cli = sanitizeCliTransportBoundary({ cliExitCode: 1, transportClassification: 'OFFLINE_CLI' });
    assert.equal(cli.observedSqlExecution, false);
  });
});
