#!/usr/bin/env node
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { buildFrozenPrestartManifest, hashFrozenManifest } from '../src/frozenManifest.js';
import { s5RuntimePaths } from '../src/osPrincipal.js';

const paths = s5RuntimePaths();
const manifest = buildFrozenPrestartManifest();
const hash = hashFrozenManifest(manifest);
mkdirSync(path.dirname(paths.frozenManifestPath), { recursive: true, mode: 0o750 });
writeFileSync(paths.frozenManifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({ hash, path: paths.frozenManifestPath }, null, 2)}\n`);
