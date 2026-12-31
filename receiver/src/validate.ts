/**
 * The two request bodies. The allowed values are those of `data/usage/schema.json`,
 * passed in parsed. Nothing here says which value was wrong: a refusal names only
 * the stage, because an answer or a log line must not repeat anything received.
 */

export const MAX_BODY_BYTES = 2_048;
export const MAX_FORGET_IDS = 32;

export interface Schema {
  schema: number;
  windows: string[];
  languages: string[];
  features: string[];
  problems: string[];
}

/** A checked note, without its number. */
export interface Note {
  week: string;
  version: string;
  windows: string;
  language: string;
  features: string[];
  problems: string[];
}

export type Refusal = 'not_json' | 'bad_shape' | 'bad_week';

const NOTE_KEYS = ['schema', 'week', 'id', 'version', 'windows', 'language', 'features', 'problems'];

const ID = /^[0-9a-f]{32}$/;
const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;

/** Every JSON string, with the colon after it when the string is a key. */
const JSON_STRING = /"[^"\\]*(?:\\.[^"\\]*)*"\s*(:)?/g;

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

/** Listed values only, each once, in the schema's order. */
function isSelection(value: unknown, allowed: string[]): value is string[] {
  if (!Array.isArray(value)) return false;
  let previous = -1;
  for (const item of value) {
    const index = allowed.indexOf(item);
    if (index <= previous) return false;
    previous = index;
  }
  return true;
}

/**
 * The body as an object with exactly these keys, each written once.
 * `JSON.parse` keeps only the last of two equal keys, so the text is counted.
 * No accepted body holds an object inside another.
 */
function parseObject(body: Uint8Array, keys: string[]): JsonObject | 'not_json' | 'bad_shape' {
  let json: string;
  let value: unknown;
  try {
    json = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
    value = JSON.parse(json);
  } catch {
    return 'not_json';
  }
  if (!isObject(value) || !hasExactly(value, keys)) return 'bad_shape';

  let written = 0;
  for (const match of json.matchAll(JSON_STRING)) if (match[1]) written += 1;
  return written === keys.length ? value : 'bad_shape';
}

/** The checked note and its number, or the stage that refused the body. */
export function parseNote(body: Uint8Array, schema: Schema, weeks: string[]): { id: string; note: Note } | Refusal {
  const value = parseObject(body, NOTE_KEYS);
  if (typeof value === 'string') return value;

  const { week, id, version, windows, language, features, problems } = value;
  if (value.schema !== schema.schema) return 'bad_shape';
  if (!matches(id, ID) || !matches(version, VERSION)) return 'bad_shape';
  if (!isOneOf(windows, schema.windows) || !isOneOf(language, schema.languages)) return 'bad_shape';
  if (!isSelection(features, schema.features) || !isSelection(problems, schema.problems)) return 'bad_shape';
  if (!isOneOf(week, weeks)) return 'bad_week';

  return { id, note: { week, version, windows, language, features, problems } };
}

/** The numbers to forget, or the stage that refused the body. */
export function parseForget(body: Uint8Array): string[] | Refusal {
  const value = parseObject(body, ['ids']);
  if (typeof value === 'string') return value;

  const { ids } = value;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_FORGET_IDS) return 'bad_shape';
  if (!ids.every((id) => matches(id, ID))) return 'bad_shape';
  return ids as string[];
}
