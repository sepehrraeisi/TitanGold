import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createDefaultGithubReader,
  createGithubRestPrReader,
} from '../src/evidenceVerifier.js';

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body);
    },
  };
}

test('REST reader maps merged PR metadata and complete file list', async () => {
  const fetchImpl = async (url) => {
    if (url.endsWith('/pulls/394')) {
      return jsonResponse(200, {
        number: 394,
        state: 'closed',
        merged_at: '2026-01-01T00:00:00Z',
        changed_files: 2,
        merge_commit_sha: '9aa8b2f01cf715cac8de9189c87e98b634a03329',
        html_url: 'https://github.com/sepehrraeisi/TitanGold/pull/394',
        title: 'example',
        base: { sha: '129e6f29504a5b397c3ac7e9d84ae8c5f08d3e49', ref: 'main' },
        head: { sha: '5b9874c5850c85056ec83d59a6fcd9dbaf3556a7', ref: 'feature' },
      });
    }
    if (url.includes('/pulls/394/files')) {
      return jsonResponse(200, [{ filename: 'a.md' }, { filename: 'b.md' }]);
    }
    return jsonResponse(404, { message: 'missing' });
  };
  const reader = createGithubRestPrReader({ fetchImpl });
  const result = await reader.fetchPullRequest({
    repository: 'sepehrraeisi/TitanGold',
    prNumber: 394,
  });
  assert.equal(result.ok, true);
  assert.equal(result.data.state, 'MERGED');
  assert.equal(result.data.changedFilesCount, 2);
  assert.deepEqual(result.data.changedFiles, ['a.md', 'b.md']);
});

test('REST reader fail-closes on incomplete file count', async () => {
  const fetchImpl = async (url) => {
    if (url.endsWith('/pulls/7')) {
      return jsonResponse(200, {
        number: 7,
        state: 'open',
        changed_files: 3,
        base: { sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', ref: 'main' },
        head: { sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', ref: 'feature' },
      });
    }
    return jsonResponse(200, [{ filename: 'only-one.md' }]);
  };
  const reader = createGithubRestPrReader({ fetchImpl });
  const result = await reader.fetchPullRequest({
    repository: 'sepehrraeisi/TitanGold',
    prNumber: 7,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'FILE_COUNT_MISMATCH');
});

test('default reader falls back to REST after gh 401', async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes('/pulls/394/files')) {
      return jsonResponse(200, [{ filename: 'docs/a.md' }]);
    }
    return jsonResponse(200, {
      number: 394,
      state: 'closed',
      merged_at: '2026-01-01T00:00:00Z',
      changed_files: 1,
      merge_commit_sha: '9aa8b2f01cf715cac8de9189c87e98b634a03329',
      base: { sha: '129e6f29504a5b397c3ac7e9d84ae8c5f08d3e49', ref: 'main' },
      head: { sha: '5b9874c5850c85056ec83d59a6fcd9dbaf3556a7', ref: 'feature' },
    });
  };
  const reader = createDefaultGithubReader({
    ghPath: '/bin/false',
    fetchImpl,
  });
  const result = await reader.fetchPullRequest({
    repository: 'sepehrraeisi/TitanGold',
    prNumber: 394,
  });
  assert.equal(result.ok, true);
  assert.equal(result.data.prNumber, 394);
});
