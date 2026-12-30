/**
 * The report's shape (schema 1). Nothing here says which value was wrong: a
 * refusal names only the stage, because an answer or a log line must not repeat
 * anything a person wrote.
 */

export const MAX_TEXT_CHARS = 4000;
export const MAX_CONTACT_CHARS = 200;

const KINDS = ['problem', 'idea'];
const AREAS = ['messages', 'blogs', 'memories', 'backup', 'sign_in', 'app', 'other'];
const LOCALES = ['en', 'ja', 'zh-TW', 'zh-CN', 'yue'];

const VERSION = /^[A-Za-z0-9.+-]{1,32}$/;
const OS_NAME = /^[A-Za-z0-9 ._+()-]{1,32}$/;
const OS_RELEASE = /^[A-Za-z0-9 ._+()-]{1,64}$/;

const REQUIRED_KEYS = ['schema', 'kind', 'area', 'text', 'app', 'os', 'locale'];

/** Every JSON string, with the colon after it when the string is a key. */
const JSON_STRING = /"[^"\\]*(?:\\.[^"\\]*)*"\s*(:)?/g;

/** With the `u` flag this matches only a surrogate that is not part of a pair. */
const LONE_SURROGATE = /\p{Surrogate}/u;

export interface Report {
  kind: string;
  area: string;
  text: string;
  contact: string | null;
  app: { version: string; sdk: string };
  os: { name: string; release: string };
  locale: string;
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactly(value: JsonObject, keys: string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function isOneOf(value: unknown, allowed: string[]): value is string {
  return typeof value === 'string' && allowed.includes(value);
}

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value);
}

/** A string of 1 to `max` Unicode code points (what Python's `len` counts). */
function isText(value: unknown, max: number): value is string {
  if (typeof value !== 'string' || LONE_SURROGATE.test(value)) return false;
  const length = Array.from(value).length;
  return length >= 1 && length <= max;
}

/** How many keys the JSON text writes. `JSON.parse` keeps only the last of two equal keys. */
function countKeys(json: string): number {
  let count = 0;
  for (const match of json.matchAll(JSON_STRING)) if (match[1]) count += 1;
  return count;
}

/** The checked report, or the stage that refused the body. */
export function parseReport(body: Uint8Array): Report | 'json' | 'shape' {
  let json: string;
  let value: unknown;
  try {
    json = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
    value = JSON.parse(json);
  } catch {
    return 'json';
  }

  if (!isObject(value)) return 'shape';
  const hasContact = Object.hasOwn(value, 'contact');
  if (!hasExactly(value, hasContact ? [...REQUIRED_KEYS, 'contact'] : REQUIRED_KEYS)) return 'shape';

  const { schema, kind, area, text, contact, app, os, locale } = value;
  if (schema !== 1) return 'shape';
  if (!isOneOf(kind, KINDS) || !isOneOf(area, AREAS) || !isOneOf(locale, LOCALES)) return 'shape';
  if (!isText(text, MAX_TEXT_CHARS) || text.trim() === '') return 'shape';
  if (hasContact && !isText(contact, MAX_CONTACT_CHARS)) return 'shape';
  if (!isObject(app) || !hasExactly(app, ['version', 'sdk'])) return 'shape';
  if (!matches(app.version, VERSION) || !matches(app.sdk, VERSION)) return 'shape';
  if (!isObject(os) || !hasExactly(os, ['name', 'release'])) return 'shape';
  if (!matches(os.name, OS_NAME) || !matches(os.release, OS_RELEASE)) return 'shape';

  const distinctKeys = Object.keys(value).length + Object.keys(app).length + Object.keys(os).length;
  if (countKeys(json) !== distinctKeys) return 'shape';

  return {
    kind,
    area,
    text,
    contact: hasContact ? (contact as string) : null,
    app: { version: app.version, sdk: app.sdk },
    os: { name: os.name, release: os.release },
    locale,
  };
}
