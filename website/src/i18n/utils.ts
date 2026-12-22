import { translations, defaultLang, type Lang } from './translations';

export function getLangFromUrl(url: URL): Lang {
  const [, lang] = url.pathname.split('/');
  if (lang && lang in translations) return lang as Lang;
  return defaultLang;
}

/** The string for `key`, with `{name}` placeholders filled from `vars`. */
export function t(lang: Lang, key: string, vars: Record<string, string | number> = {}): string {
  const raw = translations[lang][key] ?? translations[defaultLang][key];
  if (raw === undefined) throw new Error(`Missing translation key: ${key}`);
  return raw.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in vars ? String(vars[name]) : whole,
  );
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * `t` as HTML: the text is escaped, then each `[[<lang>|text]]` becomes
 * `<span lang="<lang>">text</span>`. For `set:html` only.
 */
export function rich(lang: Lang, key: string, vars: Record<string, string | number> = {}): string {
  return escapeHtml(t(lang, key, vars)).replace(
    /\[\[([A-Za-z-]+)\|([^\]]+)\]\]/g,
    (_whole, code: string, text: string) => `<span lang="${code}">${text}</span>`,
  );
}

/** `t` with the inline markup removed (for attributes and meta tags). */
export function plain(lang: Lang, key: string, vars: Record<string, string | number> = {}): string {
  return t(lang, key, vars).replace(/\[\[[A-Za-z-]+\|([^\]]+)\]\]/g, '$1');
}

export function getLocalizedPath(lang: Lang, path: string = '/'): string {
  if (lang === defaultLang) return path;
  return `/${lang}${path}`;
}
