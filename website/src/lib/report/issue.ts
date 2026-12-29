/** What a report looks like as an issue: its reference, title, labels and body. */

import { createHash } from 'node:crypto';
import type { Report } from './validate.ts';

/** 32 characters, so 5 bits pick one evenly. No I, O, 0 or 1. */
const REFERENCE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const REFERENCE_LENGTH = 6;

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

export function buildIssue(report: Report, reference: string, receivedAt: number): NewIssue {
  const { kind, area, text, contact, app, os, locale } = report;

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

  return {
    title: `${titleMark(reference)} ${kind} / ${area} / v${app.version}`,
    labels,
    body: `${parts.join('\n\n')}\n`,
  };
}
