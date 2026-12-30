import type { APIRoute } from 'astro';
import { handleReport } from '../../lib/report/handler.ts';

export const prerender = false;

const answer: APIRoute = ({ request }) =>
  handleReport(request, {
    fetch: globalThis.fetch,
    now: Date.now,
    env: process.env,
    log: (line) => console.log(line),
  });

export const POST = answer;
/** Every other method; the handler answers 405. */
export const ALL = answer;
