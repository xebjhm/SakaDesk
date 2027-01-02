/** What a report looks like as an issue: its reference, title, labels and body. */

import { createHash } from 'node:crypto';
import type { Diagnostics, Facts, Report } from './validate.ts';

/** 32 characters, so 5 bits pick one evenly. No I, O, 0 or 1. */
const REFERENCE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const REFERENCE_LENGTH = 6;
/** GitHub refuses a longer issue body. */
export const MAX_ISSUE_CHARS = 65_536;

export interface NewIssue {
  title: string;
  labels: string[];
  body: string;
}

/** `R-` plus six characters from the SHA-256 of the exact bytes received. */
export function referenceOf(body: Uint8Array): string {
  const digest = createHash('sha256').update(body).digest();
  let reference = 'R-';
  for (const byte of digest.subarray(0, REFERENCE_LENGTH)) reference += REFERENCE_ALPHABET[byte & 31];
  return reference;
}

/** The reference as it stands in a title. No checked value can contain a bracket. */
export function titleMark(reference: string): string {
  return `[${reference}]`;
}

/** Where a Markdown renderer ends a line. */
const LINE_END = /\r\n|\n|\r/;

/**
 * `text` as an indented code block: four spaces before every line, the empty ones
 * included, so that no line of it stands outside the block. Such a block has no
 * closing line that the text could imitate. It needs a blank line before and after.
 */
export function indented(text: string): string {
  return text
    .split(LINE_END)
    .map((line) => `    ${line}`)
    .join('\n');
}

/** One collapsed part of the attachment. */
interface Part {
  title: string;
  /** What the summary says in brackets: counts only, never the attachment's text. */
  counts: string[];
  lines: string[];
  /** Which end of `lines` stays when the part has to be cut. */
  keep: 'start' | 'end';
}

/** One `key: value` line for each fact; the keys of nested objects are joined by dots. */
function factLines(facts: Facts, prefix = ''): string[] {
  return Object.entries(facts).flatMap(([key, value]) => {
    const name = `${prefix}${key}`;
    if (typeof value !== 'object' || value === null) return [`${name}: ${value}`];
    return Object.keys(value).length === 0 ? [`${name}: (none)`] : factLines(value, `${name}.`);
  });
}

function partsOf({ facts, errors, trail, crash, omitted }: Diagnostics): Part[] {
  const part = (title: string, counts: string[], text: string, keep: 'start' | 'end'): Part => ({
    title,
    counts,
    lines: (text || '(none)').split(LINE_END),
    keep,
  });
  const leftOut = (count: number, unit = '') => (count > 0 ? [`${count}${unit} left out`] : []);
  const characters = Array.from(crash).length;
  return [
    part('This PC and sync', [], factLines(facts).join('\n'), 'start'),
    part('Recent errors', [`${errors.length}`, ...leftOut(omitted.errors)], errors.join('\n\n'), 'end'),
    part('Activity trail', [`${trail.length}`, ...leftOut(omitted.trail)], trail.join('\n'), 'end'),
    part('Last crash', [`${characters} characters`, ...leftOut(omitted.crash_chars, ' characters')], crash, 'end'),
  ];
}

/** The blank lines end the HTML blocks, so that what is between them is a code block. */
function collapsed({ title, counts, lines }: Part): string {
  const summary = counts.length > 0 ? `${title} (${counts.join(', ')})` : title;
  return `<details><summary>${summary}</summary>\n\n${indented(lines.join('\n'))}\n\n</details>`;
}

/**
 * The attachment's collapsed blocks in at most `room` characters. The indent can
 * make an accepted request too long for GitHub (a text of little but line breaks),
 * so the longest part is halved, and its summary says so, until all of it fits. The
 * newest lines of the errors, the trail and the crash stay, and the first facts.
 */
function attachmentBlocks(diagnostics: Diagnostics, room: number): string {
  const parts = partsOf(diagnostics);
  for (;;) {
    const blocks = parts.map(collapsed);
    const joined = blocks.join('\n\n');
    if (joined.length <= room) return joined;
    let longest = -1;
    for (let index = 0; index < parts.length; index += 1) {
      if (parts[index].lines.length > 1 && (longest < 0 || blocks[index].length > blocks[longest].length)) {
        longest = index;
      }
    }
    // Only single lines are left; the request's own size limit keeps those short enough.
    if (longest < 0) return joined;
    const part = parts[longest];
    const half = Math.floor(part.lines.length / 2);
    part.lines = part.keep === 'start' ? part.lines.slice(0, half) : part.lines.slice(-half);
    if (!part.counts.includes('cut to fit')) part.counts.push('cut to fit');
  }
}

export function buildIssue(report: Report, reference: string, receivedAt: number): NewIssue {
  const { kind, area, text, contact, app, os, locale, diagnostics } = report;

  const labels = ['report', `kind:${kind}`, `area:${area}`, `v${app.version}`, `lang:${locale}`];
  if (contact !== null) labels.push('has-contact');

  const facts = [
    ['Reference', reference],
    ['Kind', kind],
    ['Area', area],
    ['App version', app.version],
    ['SDK version', app.sdk],
    ['Operating system', `${os.name} ${os.release}`],
    ['Language', locale],
    ['Received at (UTC)', new Date(receivedAt).toISOString()],
  ];
  const table = ['| Fact | Value |', '|---|---|', ...facts.map(([name, value]) => `| ${name} | \`${value}\` |`)];

  const parts = [table.join('\n'), '### What the person wrote', indented(text)];
  if (contact !== null) parts.push('### Contact', indented(contact));

  if (diagnostics !== undefined) {
    // Two for the blank line before the blocks, one for the final line break.
    parts.push(attachmentBlocks(diagnostics, MAX_ISSUE_CHARS - parts.join('\n\n').length - 3));
  }

  return {
    title: `${titleMark(reference)} ${kind} / ${area} / v${app.version}`,
    labels,
    body: `${parts.join('\n\n')}\n`,
  };
}
