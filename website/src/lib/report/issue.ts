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

/**
 * `text`, unchanged, in a code fence longer than any run of backticks in it, so
 * that no line of it can close the fence and nothing in it is rendered.
 */
export function fenced(text: string): string {
  let longest = 0;
  for (const [run] of text.matchAll(/`+/g)) longest = Math.max(longest, run.length);
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}\n${text}\n${fence}`;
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

  const parts = [table.join('\n'), '### What the person wrote', fenced(text)];
  if (contact !== null) parts.push('### Contact', fenced(contact));

  return {
    title: `${titleMark(reference)} ${kind} / ${area} / v${app.version}`,
    labels,
    body: `${parts.join('\n\n')}\n`,
  };
}
