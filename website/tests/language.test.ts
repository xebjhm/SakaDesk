import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

import { LANGUAGE_COOKIE, languageCookie } from '../src/language.ts';

const website = new URL('../', import.meta.url);

interface Condition {
  type: string;
  key: string;
  value?: string;
}
interface Redirect {
  source: string;
  has?: Condition[];
  missing?: Condition[];
  destination: string;
  permanent?: boolean;
}

const redirects: Redirect[] = JSON.parse(readFileSync(new URL('vercel.json', website), 'utf8')).redirects;

function condition(list: Condition[] | undefined, type: string, key: string): Condition | undefined {
  return list?.find((c) => c.type === type && c.key === key);
}

/** Vercel matches a condition's value against the whole text; anchoring keeps the test as strict. */
function matches(pattern: string, text: string): boolean {
  return new RegExp(`^(?:${pattern})$`).test(text);
}

/**
 * Where `/` leads for a browser language header and a stored choice: the first rule whose
 * conditions all hold, as Vercel applies them.
 */
function landing(acceptLanguage: string | undefined, chosen?: string): string {
  for (const rule of redirects) {
    const header = condition(rule.has, 'header', 'accept-language');
    const cookie = condition(rule.has, 'cookie', LANGUAGE_COOKIE);
    if (header?.value && (acceptLanguage === undefined || !matches(header.value, acceptLanguage))) continue;
    if (cookie?.value && (chosen === undefined || !matches(cookie.value, chosen))) continue;
    if (chosen !== undefined && condition(rule.missing, 'cookie', LANGUAGE_COOKIE)) continue;
    return rule.destination;
  }
  return '/';
}

test('the first language of the browser picks the page', () => {
  const cases: Array<[string | undefined, string]> = [
    ['zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7', '/zh-tw/'],
    ['zh-tw', '/zh-tw/'],
    ['zh-HK,zh;q=0.9', '/zh-tw/'],
    ['zh-MO', '/zh-tw/'],
    ['zh-Hant-TW,zh;q=0.9', '/zh-tw/'],
    ['ja,en-US;q=0.9,en;q=0.8', '/ja/'],
    ['ja-JP', '/ja/'],
    ['ja', '/ja/'],
    ['zh-CN,zh;q=0.9', '/zh-cn/'],
    ['zh', '/zh-cn/'],
    ['zh-SG', '/zh-cn/'],
    ['zh-Hans-CN', '/zh-cn/'],
    // Language tags are case-insensitive.
    ['ZH-tw', '/zh-tw/'],
    ['JA-jp', '/ja/'],
    ['ZH-cn', '/zh-cn/'],
    ['en-US,en;q=0.9', '/'],
    ['ko-KR,ko;q=0.9', '/'],
    ['*', '/'],
    ['', '/'],
    [undefined, '/'],
  ];
  for (const [header, expected] of cases) {
    assert.equal(landing(header), expected, `Accept-Language: ${header}`);
  }
});

test('a language further down the list does not redirect', () => {
  assert.equal(landing('en-US,en;q=0.9,ja;q=0.8'), '/');
  assert.equal(landing('en-US,zh-TW;q=0.9'), '/');
  assert.equal(landing('fr,zh;q=0.5'), '/');
  // Javanese and Zhuang start with the same letters as ja and zh.
  assert.equal(landing('jv-ID'), '/');
  assert.equal(landing('zha'), '/');
});

test('a language picked by hand wins over the browser language', () => {
  for (const header of ['zh-TW', 'ja', 'zh-CN', 'en-US', undefined]) {
    assert.equal(landing(header, 'en'), '/', `en with ${header}`);
    assert.equal(landing(header, 'zh-tw'), '/zh-tw/', `zh-tw with ${header}`);
    assert.equal(landing(header, 'ja'), '/ja/', `ja with ${header}`);
    assert.equal(landing(header, 'zh-cn'), '/zh-cn/', `zh-cn with ${header}`);
  }
});

test('a stored value that is no page language redirects nowhere', () => {
  for (const chosen of ['', 'fr', 'ja/../x', 'JA', 'zh-tw2']) {
    assert.equal(landing('ja', chosen), '/', chosen);
  }
});

test('only the address without a language redirects, and never for good', () => {
  for (const rule of redirects) {
    assert.equal(rule.source, '/');
    assert.equal(rule.permanent, false);
  }
});

test('every rule either reads the stored choice or steps aside for it', () => {
  const byChoice = redirects.filter((rule) => condition(rule.has, 'cookie', LANGUAGE_COOKIE));
  const byBrowser = redirects.filter((rule) => condition(rule.has, 'header', 'accept-language'));
  assert.equal(byChoice.length + byBrowser.length, redirects.length);
  for (const rule of byChoice) {
    assert.equal(rule.destination, `/${condition(rule.has, 'cookie', LANGUAGE_COOKIE)?.value}/`);
  }
  for (const rule of byBrowser) {
    assert.deepEqual(rule.missing, [{ type: 'cookie', key: LANGUAGE_COOKIE }]);
  }
});

test('every redirect leads to a page that exists', () => {
  for (const rule of redirects) {
    const page = new URL(`src/pages${rule.destination}index.astro`, website);
    assert.ok(existsSync(page), rule.destination);
  }
});

test('the stored choice is the cookie the redirects look for', () => {
  const cookie = languageCookie('zh-tw');
  assert.match(cookie, new RegExp(`^${LANGUAGE_COOKIE}=zh-tw; `));
  assert.match(cookie, /; Path=\/; /);
  assert.match(cookie, /; SameSite=Lax; Secure$/);
});

test('every language link stores its language', () => {
  for (const file of ['src/components/Nav.astro', 'src/components/Footer.astro']) {
    const source = readFileSync(new URL(file, website), 'utf8');
    const links = source.match(/href=\{getLocalizedPath\(code\)\}/g) ?? [];
    const marked = source.match(/data-lang-choice=\{code\}/g) ?? [];
    assert.ok(links.length > 0, file);
    assert.equal(marked.length, links.length, file);
  }
});
