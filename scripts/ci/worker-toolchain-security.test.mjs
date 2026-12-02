import fs from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PINNED_WRANGLER_VERSION } from '../verified-wrangler.mjs';

const root = new URL('../../', import.meta.url);
const require = createRequire(new URL('package.json', root));
const manifest = JSON.parse(fs.readFileSync(new URL('package.json', root), 'utf8'));
const pinnedVersion = manifest.devDependencies.wrangler;
const launchers = [
  'jev-cloud-smoke', 'jev-contextual-cloud-eval', 'jev-first-remote-eval',
  'jev-temporal-cloud-eval', 'jev-user-context-remote-eval',
];

describe('Worker toolchain security and launcher pin contract', () => {
  it.each(launchers)('keeps %s on the exact supported toolchain', (launcher) => {
    const source = fs.readFileSync(new URL(`scripts/${launcher}.mjs`, root), 'utf8');
    expect(PINNED_WRANGLER_VERSION).toBe(pinnedVersion);
    expect(source).toContain("import { loadVerifiedWrangler, PINNED_WRANGLER_VERSION } from './verified-wrangler.mjs'");
    expect(source).toContain('return loadVerifiedWrangler({');
  });

  it('keeps the executable internal runbook example aligned with the pin', () => {
    const runbook = fs.readFileSync(new URL('docs/work/tooling-operations-runbook.md', root), 'utf8');
    expect(runbook).toContain(`--package=wrangler@${pinnedVersion} -- node scripts/jev-cloud-smoke.mjs`);
  });

  it('uses the patched transport from the real Miniflare installation', () => {
    const miniflareRequire = createRequire(require.resolve('miniflare'));
    expect(miniflareRequire('undici/package.json').version).toBe('7.30.2');
    expect(miniflareRequire('ws/package.json').version).toBe('8.23.1');
  });

  it('resolves the patched native image dependency from the pinned Miniflare', () => {
    const miniflareRequire = createRequire(require.resolve('miniflare'));
    const sharp = miniflareRequire('sharp');
    expect(sharp.versions.sharp).toBe('0.35.5');
    expect(sharp.versions.rsvg).toBe('2.63.2');
  });

  it('uses the patched external transport from the audited Wrangler CLI', () => {
    const wranglerPackagePath = require.resolve('wrangler/package.json');
    const installed = JSON.parse(fs.readFileSync(wranglerPackagePath, 'utf8'));
    expect(installed.version).toBe(pinnedVersion);
    const cliPath = resolve(dirname(wranglerPackagePath), 'wrangler-dist/cli.js');
    const cli = fs.readFileSync(cliPath, 'utf8');
    // 4.166.0 uses an external Undici dependency. Fail closed if packaging
    // changes: npm audit cannot inspect an embedded copy.
    expect(cli).toMatch(/\brequire\(["']undici["']\)/);
    expect(cli).not.toMatch(/\.pnpm\/undici@[^/]+\/node_modules\/undici\//);
    expect(installed.dependencies.undici).toBe('7.30.2');
    const cliRequire = createRequire(cliPath);
    expect(cliRequire('undici/package.json').version).toBe('7.30.2');
  });
});
