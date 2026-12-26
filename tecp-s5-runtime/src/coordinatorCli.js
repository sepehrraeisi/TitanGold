#!/usr/bin/env node
import { coordinatorHandle } from './coordinator.js';
import { s5RuntimePaths } from './osPrincipal.js';

const paths = s5RuntimePaths();
if (!paths.isolated && typeof process.getuid === 'function' && process.getuid() !== 0) {
  process.stdout.write(`${JSON.stringify({ ok: false, code: 'DENY_DIRECT_COORDINATOR' })}\n`);
  process.exit(2);
}

const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', async () => {
  try {
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    const result = await coordinatorHandle(input.request || {}, input.peer || {}, input.options || {});
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (err) {
    process.stdout.write(`${JSON.stringify({ ok: false, code: 'COORDINATOR_EXCEPTION', message: err.message })}\n`);
    process.exitCode = 1;
  }
});
