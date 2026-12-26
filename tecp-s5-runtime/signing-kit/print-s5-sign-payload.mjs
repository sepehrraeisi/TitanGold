#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { canonicalS5GrantPayload } from '../src/missionGrant.js';

const claimsPath = process.argv[2];
if (!claimsPath) {
  console.error('usage: print-s5-sign-payload.mjs /absolute/claims.json');
  process.exit(2);
}
const claims = JSON.parse(readFileSync(claimsPath, 'utf8'));
process.stdout.write(canonicalS5GrantPayload(claims));
