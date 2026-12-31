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

/** Where `/` leads for a browser language header: the first rule that matches, as Vercel applies them. */
function landing(acceptLanguage: string | undefined, cookie = false): string {
  for (const rule of redirects) {
    const header = rule.has?.find((c) => c.type === 'header' && c.key === 'accept-language');
    if (!header?.value || acceptLanguage === undefined) continue;
    if (cookie && rule.missing?.some((c) => c.type === 'cookie' && c.key === LANGUAGE_COOKIE)) continue;
    // Vercel matches the whole header value; anchoring here keeps the test at least as strict.
    if (new RegExp(`^(?:${header.value})$`).test(acceptLanguage)) return rule.destination;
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

test('a visitor who picked a language is never redirected', () => {
  for (const header of ['zh-TW', 'ja', 'zh-CN']) {
    assert.equal(landing(header, true), '/', header);
  }
});

test('only the address without a language redirects, and never for good', () => {
  assert.equal(redirects.length, 3);
  for (const rule of redirects) {
    assert.equal(rule.source, '/');
    assert.equal(rule.permanent, false);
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
