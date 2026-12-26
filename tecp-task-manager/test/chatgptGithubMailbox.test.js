import assert from 'node:assert/strict';
import test from 'node:test';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createChatgptGithubMailbox } from '../src/chatgptGithubMailbox.js';

test('mailbox rejects unauthorized authors, replay, edits, and confidential public transport', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'tecp-mail-'));
  try {
    const mailbox = createChatgptGithubMailbox({
      dataDir: dir,
      allowlistedAuthors: ['sepehrraeisi'],
    });
    const denied = await mailbox.submit({
      requestId: 'r1',
      author: 'intruder',
      body: 'do work',
    });
    assert.equal(denied.code, 'UNAUTHORIZED_AUTHOR');
    const traversal = await mailbox.submit({
      requestId: '../escape',
      author: 'sepehrraeisi',
      body: 'nope',
    });
    assert.equal(traversal.code, 'INVALID_MAILBOX_REQUEST_ID');
    const submitted = await mailbox.submit({
      requestId: 'r1',
      author: 'sepehrraeisi',
      body: 'non-sensitive ping',
    });
    assert.equal(submitted.ok, true);
    assert.equal(submitted.request.executionAuthorized, false);
    assert.equal(submitted.request.chatgptOriginProven, false);
    const replay = await mailbox.submit({
      requestId: 'r1',
      author: 'sepehrraeisi',
      body: 'non-sensitive ping',
    });
    assert.equal(replay.code, 'REPLAY_REJECTED');
    const edited = await mailbox.submit({
      requestId: 'r2',
      author: 'sepehrraeisi',
      body: 'changed',
      edited: true,
    });
    assert.equal(edited.code, 'REQUEST_EDIT_REJECTED_IMMUTABLE_BINDING');
    const confidential = await mailbox.submit({
      requestId: 'r3',
      author: 'sepehrraeisi',
      body: 'secret engineering',
      confidentialityClass: 'CONFIDENTIAL',
    });
    assert.equal(confidential.code, 'CONFIDENTIAL_REQUEST_REQUIRES_PRIVATE_TRANSPORT');
    const noGrant = await mailbox.authorizeExecution({ requestId: 'r1' });
    assert.equal(noGrant.code, 'OWNER_DECISION_REQUIRED');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('sanitized result delivery withholds secret-like material', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'tecp-mail-'));
  try {
    const mailbox = createChatgptGithubMailbox({
      dataDir: dir,
      allowlistedAuthors: ['sepehrraeisi'],
    });
    await mailbox.submit({ requestId: 'r9', author: 'sepehrraeisi', body: 'ok' });
    await mailbox.authorizeExecution({
      requestId: 'r9',
      ownerDecision: { ok: true, decisionId: 'd1' },
      executionGrant: { valid: true, grantId: 'g1' },
    });
    const blocked = await mailbox.deliverResult({
      requestId: 'r9',
      result: { token: 'ghp_abcdefghijklmnopqrstuvwxyz1234' },
    });
    assert.equal(blocked.code, 'SANITIZED_RESULT_BLOCKED');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
