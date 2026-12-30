import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const website = new URL('../', import.meta.url);

const why =
  'The site must stay purely static: with a server function, the installed @astrojs/vercel ' +
  '8.2.11 (CVE-2026-33768) lets any caller make it serve another host\'s content from the ' +
  'official domain. Upgrade the adapter to a fixed version first (src/lib/report/README.md).';

test('no page is built on demand', () => {
  const pages = fileURLToPath(new URL('src/pages/', website));
  const onDemand = readdirSync(pages, { recursive: true, encoding: 'utf8' }).filter((name) => {
    const path = `${pages}${name}`;
    return statSync(path).isFile() && /\bprerender\s*=\s*false\b/.test(readFileSync(path, 'utf8'));
  });

  assert.deepEqual(onDemand, [], why);
});

test('the site is not configured for server output', () => {
  const config = readFileSync(new URL('astro.config.mjs', website), 'utf8');

  assert.doesNotMatch(config, /\boutput\s*:\s*['"`]server['"`]/, why);
});
