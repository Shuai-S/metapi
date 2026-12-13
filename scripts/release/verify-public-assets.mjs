import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function verifyPublicAssets(release, expectedNames) {
  if (release?.isDraft !== false || !Array.isArray(release.assets)) throw new Error('Expected a published release with assets');
  for (const name of expectedNames) {
    const matches = release.assets.filter((asset) => asset.name === name);
    if (matches.length !== 1 || !(matches[0].size > 0)) throw new Error(`Published release asset is missing or empty: ${name}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const release = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const bundles = readdirSync('server-assets').filter((name) => name.endsWith('.tar.gz'));
  if (!bundles.length) throw new Error('Expected server release bundles');
  verifyPublicAssets(release, [...bundles, 'checksums.txt', 'checksums.txt.sigstore.json']);
}
