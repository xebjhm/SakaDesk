/**
 * Remembers the language a visitor picked by hand.
 *
 * The address without a language (`/`) sends a browser set to Japanese or Chinese to that
 * language's page (the `redirects` in vercel.json). A language picked by hand wins over the
 * browser's: a click on a language link stores the choice in a cookie, and from then on `/`
 * leads to the chosen language's page (English stays on `/`), whatever the browser is set to.
 *
 * The cookie holds only the language code. It is first-party and lasts a year.
 */

/** The cookie the redirects in vercel.json look for. Keep the two in step (tests/language.test.ts). */
export const LANGUAGE_COOKIE = 'lang';

const ONE_YEAR_S = 60 * 60 * 24 * 365;

/** The `document.cookie` assignment that stores `code` as the chosen language. */
export function languageCookie(code: string): string {
  return `${LANGUAGE_COOKIE}=${encodeURIComponent(code)}; Path=/; Max-Age=${ONE_YEAR_S}; SameSite=Lax; Secure`;
}

/** Makes every language link (`data-lang-choice`) store its language before the page changes. */
export function rememberLanguageChoice(links: Iterable<HTMLAnchorElement>): void {
  for (const link of links) {
    link.addEventListener('click', () => {
      const code = link.dataset.langChoice;
      if (code) document.cookie = languageCookie(code);
    });
  }
}
