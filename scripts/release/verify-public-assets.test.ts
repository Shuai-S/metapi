import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTempDir } from '../../src/server/test-fixtures/tempDir.js';
import { describe, expect, it } from 'vitest';
import { verifyPublicAssets } from './verify-public-assets.mjs';

describe('published release promotion recovery', () => {
  it('checks server archives and their signed manifest using only the server artifacts directory', () => {
    const cwd = createTempDir('metapi-published-assets-');
    const script = fileURLToPath(new URL('./verify-public-assets.mjs', import.meta.url));
    const run = () => spawnSync(process.execPath, [script, 'release-state.json'], { cwd, encoding: 'utf8' });
    const bundles = ['amd64', 'arm64'].map((arch) => `metapi-server-v1.4.2-linux-${arch}.tar.gz`);
    const assets = [...bundles, 'checksums.txt', 'checksums.txt.sigstore.json'].map((name) => ({ name, size: 64 }));
    const statePath = join(cwd, 'release-state.json');
    const output = join(cwd, 'server-assets');
    mkdirSync(output);
    writeFileSync(statePath, JSON.stringify({ isDraft: false, assets }));
    expect(run().status).toBe(1);
    for (const bundle of bundles) writeFileSync(join(output, bundle), 'bundle');
    expect(run().status).toBe(0);
    writeFileSync(statePath, JSON.stringify({ isDraft: false, assets: assets.slice(0, -1) }));
    expect(run().stderr).toContain('checksums.txt.sigstore.json');
  });

  it('accepts complete existing assets without requiring reupload', () => {
    expect(() => verifyPublicAssets({ isDraft: false, assets: [{ name: 'server.tar.gz', size: 50 }, { name: 'checksums.txt', size: 64 }] }, ['server.tar.gz', 'checksums.txt'])).not.toThrow();
  });
  it.each([
    { isDraft: true, assets: [{ name: 'server.tar.gz', size: 50 }] },
    { isDraft: false, assets: [] },
    { isDraft: false, assets: [{ name: 'server.tar.gz', size: 0 }] },
    { isDraft: false, assets: [{ name: 'server.tar.gz', size: 50 }, { name: 'server.tar.gz', size: 50 }] },
  ])('rejects incomplete publication before promotion', (release) => {
    expect(() => verifyPublicAssets(release, ['server.tar.gz'])).toThrow();
  });
});
