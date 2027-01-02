/**
 * The report's shape (schema 1, and schema 2 which may carry diagnostics). Nothing here says which value was wrong: a
 * refusal names only the stage, because an answer or a log line must not repeat
 * anything a person wrote.
 */

export const MAX_TEXT_CHARS = 4000;
export const MAX_CONTACT_CHARS = 200;
/** Nested objects in `diagnostics.facts`, that object itself included. */
export const MAX_FACT_LEVELS = 5;
/** Keys in `diagnostics.facts`, those of the objects inside it included. */
export const MAX_FACT_KEYS = 200;

const KINDS = ['problem', 'idea'];
const AREAS = ['messages', 'blogs', 'memories', 'backup', 'sign_in', 'app', 'other'];
const LOCALES = ['en', 'ja', 'zh-TW', 'zh-CN', 'yue'];

const VERSION = /^[A-Za-z0-9.+-]{1,32}$/;
const OS_NAME = /^[A-Za-z0-9 ._+()-]{1,32}$/;
const OS_RELEASE = /^[A-Za-z0-9 ._+()-]{1,64}$/;

const REQUIRED_KEYS = ['schema', 'kind', 'area', 'text', 'app', 'os', 'locale'];
const DIAGNOSTICS_KEYS = ['facts', 'errors', 'trail', 'crash', 'omitted'];
const OMITTED_KEYS = ['errors', 'trail', 'crash_chars'];

/** Every JSON string, with the colon after it when the string is a key. */
const JSON_STRING = /"[^"\\]*(?:\\.[^"\\]*)*"\s*(:)?/g;

/** With the `u` flag this matches only a surrogate that is not part of a pair. */
const LONE_SURROGATE = /\p{Surrogate}/u;

export type Fact = string | number | boolean | null | Facts;

export interface Facts {
  [key: string]: Fact;
}

/** What the app attaches to a schema 2 report. All of it is untrusted text. */
export interface Diagnostics {
  facts: Facts;
  errors: string[];
  trail: string[];
  crash: string;
  /** How much the app left out to make the request fit. */
  omitted: { errors: number; trail: number; crash_chars: number };
}

export interface Report {
  kind: string;
  area: string;
  text: string;
  contact: string | null;
  app: { version: string; sdk: string };
  os: { name: string; release: string };
  locale: string;
  diagnostics?: Diagnostics;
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

/** A string of any length with no half of a surrogate pair. */
function isString(value: unknown): value is string {
  return typeof value === 'string' && !LONE_SURROGATE.test(value);
}

function isCount(value: unknown): boolean {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

/**
 * How many keys `facts` and the objects inside it hold, or `null` when `facts` is
 * not an object, is nested too deep, or holds a list or half a surrogate pair.
 */
function countFactKeys(facts: unknown, level = 1): number | null {
  if (!isObject(facts) || level > MAX_FACT_LEVELS) return null;
  let count = 0;
  for (const [key, value] of Object.entries(facts)) {
    if (!isString(key)) return null;
    count += 1;
    if (value === null || typeof value === 'number' || typeof value === 'boolean' || isString(value)) continue;
    const inside = countFactKeys(value, level + 1);
    if (inside === null) return null;
    count += inside;
  }
  return count;
}

/** The keys the checked attachment holds at every level, or `null` when it is refused. */
function countDiagnosticsKeys(value: unknown): number | null {
  if (!isObject(value) || !hasExactly(value, DIAGNOSTICS_KEYS)) return null;
  const { facts, errors, trail, crash, omitted } = value;
  const factKeys = countFactKeys(facts);
  if (factKeys === null || factKeys > MAX_FACT_KEYS) return null;
  if (!Array.isArray(errors) || !errors.every(isString)) return null;
  if (!Array.isArray(trail) || !trail.every(isString)) return null;
  if (!isString(crash)) return null;
  if (!isObject(omitted) || !hasExactly(omitted, OMITTED_KEYS)) return null;
  if (!OMITTED_KEYS.every((key) => isCount(omitted[key]))) return null;
  return DIAGNOSTICS_KEYS.length + factKeys + OMITTED_KEYS.length;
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
  const hasDiagnostics = Object.hasOwn(value, 'diagnostics');
  const keys = [...REQUIRED_KEYS];
  if (hasContact) keys.push('contact');
  if (hasDiagnostics) keys.push('diagnostics');
  if (!hasExactly(value, keys)) return 'shape';

  const { schema, kind, area, text, contact, app, os, locale, diagnostics } = value;
  if (schema !== 1 && schema !== 2) return 'shape';
  if (hasDiagnostics && schema !== 2) return 'shape';
  if (!isOneOf(kind, KINDS) || !isOneOf(area, AREAS) || !isOneOf(locale, LOCALES)) return 'shape';
  if (!isText(text, MAX_TEXT_CHARS) || text.trim() === '') return 'shape';
  if (hasContact && !isText(contact, MAX_CONTACT_CHARS)) return 'shape';
  if (!isObject(app) || !hasExactly(app, ['version', 'sdk'])) return 'shape';
  if (!matches(app.version, VERSION) || !matches(app.sdk, VERSION)) return 'shape';
  if (!isObject(os) || !hasExactly(os, ['name', 'release'])) return 'shape';
  if (!matches(os.name, OS_NAME) || !matches(os.release, OS_RELEASE)) return 'shape';

  const diagnosticsKeys = hasDiagnostics ? countDiagnosticsKeys(diagnostics) : 0;
  if (diagnosticsKeys === null) return 'shape';

  const distinctKeys =
    Object.keys(value).length + Object.keys(app).length + Object.keys(os).length + diagnosticsKeys;
  if (countKeys(json) !== distinctKeys) return 'shape';

  return {
    kind,
    area,
    text,
    contact: hasContact ? (contact as string) : null,
    app: { version: app.version, sdk: app.sdk },
    os: { name: os.name, release: os.release },
    locale,
    ...(hasDiagnostics ? { diagnostics: diagnostics as Diagnostics } : {}),
  };
}
