# The usage receiver

Takes the weekly usage note of the SakaDesk app from the people who turned it on. The design
is `docs/superpowers/specs/2026-12-30-app-usage-design.md`.

## What is not done

- **It is not deployed.** The app has no address for it, so nothing is sent to it.
- **There is no route file for a host.** `src/handler.ts` turns a `Request` into a `Response`;
  nothing serves it yet.
- **No database is chosen.** The statements in `src/store.ts` and `sql/001_init.sql` are
  written for PostgreSQL.
- **The SQL statements have not been run against a real database.** The tests check only what
  is handed to the query function. The in-memory store is what the behaviour is tested on.
- **Nothing schedules the expiry.** Until the host runs `expireNotes` every day, no note is
  deleted after 90 days.
- **Rate limiting (429) is left to the host.** The code has none, and anyone can post a
  made-up note that passes the checks.
- **CI does not check the types.** The folder has no dependency; the job runs the tests only.

## Routes

| Route | Body | Answers |
|---|---|---|
| `POST /v1/notes` | a note | 204 stored or already there, 400, 413, 415, 503 closed |
| `POST /v1/forget` | `{"ids": [...]}`, 1 to 32 numbers | 204 also for unknown numbers, 400, 413, 415 |
| `GET /v1/state` | | 200 `{"schema": 1, "open": true or false}` |

Another path is 404 and another method 405. Anything unexpected, such as a database that does
not answer, is 503; the app tries again. Error bodies are `{"error": "<code>"}` and never
repeat anything received. Every answer has `Cache-Control: no-store`. 429 would come from the
host.

A request has 8 seconds in all, its body included (the app waits 10). After that it is
answered 503 (`deadline`) and nothing more is read. A database call already made is not
cancelled, so a note may still be stored after the 503; the retry is then a repeat.

A forget can be overtaken: it deletes only what is stored when it runs. It cannot stop a note with that number
that arrives afterwards, or one that is being stored at that moment. The app therefore
repeats a forget later when it does not know how a send ended.

Closed means no new notes: `POST /v1/notes` is answered 503 before its body is read.
Deleting keeps working. `User-Agent` is not checked.

Both `POST` routes take `Content-Type: application/json` only; parameters such as `charset`
are allowed and case does not matter. Anything else, or none, is 415 before the body is
read. A web page must send a preflight before it can post this type to another site.
The preflight is answered 405 without CORS headers, so the browser does not send the post.

A body is at most 2,048 bytes, counted while it is read. A note is one JSON object with
exactly `schema`, `week`, `id`, `version`, `windows`, `language`, `features` and `problems`,
each written once. The values are those of `data/usage/schema.json`; the lists hold each
value once, in the file's order. `id` is 32 lower-case hex digits. `week` is the last
finished ISO week (UTC), or on a Monday also the one before it.

## What is kept

- For each note: the SHA-256 of its number, the week and the fields. No number, address,
  User-Agent or time.
- A note with a number that is already there changes nothing, whatever its fields say.
- Weekly totals for each version and field value. A note is counted in the statement that
  stores it, and taken out in the statement that deletes it on request.
- Notes are deleted 90 days after their week ends. Totals stay, so a request to forget a
  note that is older than that deletes it and leaves the totals.
- Any version of the right form is accepted, so made-up versions create totals rows, and
  totals are never deleted. A limit on requests for each address (429) slows their growth;
  it does not bound it.
- Storing and forgetting lock the totals rows in the same order, to make a deadlock between
  them unlikely. This has not been tried. A database that ends one of them for a deadlock
  causes a 503, and the app tries again.

## The log

One JSON line for each request: `event`, `route`, `outcome`, `status`; for the expiry,
`event` and `outcome`. All are fixed codes. Never a body, a number, a hash, an address, a
header or an error message. The host keeps its own request log, which this code does not
control.

Outcomes: `stored`, `repeat`, `forgotten`, `state`, `closed`, `no_route`, `method`,
`media_type`,
`too_large`, `not_json`, `bad_shape`, `bad_week`, `deadline`, `unexpected`, `expired`.

## Before it is deployed

The owner chooses the host and the database. Then:

1. Run `sql/001_init.sql` and try each statement of `src/store.ts` against that database.
   Use two notes with different versions and different values, and compare `usage_totals`
   with what it should hold after every step: store the first, store it again, store the
   second, forget the first, forget it again, run the expiry. Then, from two sessions at
   once: store the same note in both, and store a note in one while the other forgets it
   (also with another note, sharing totals rows, being stored or forgotten).
2. Write the route file. It calls `handleRequest` with
   `{ store: sqlStore(query), now: Date.now, open, schema, log }`, where `query(text, params)`
   returns the rows and commits each statement by itself, `schema` is
   `data/usage/schema.json` parsed (it lies outside this folder, so the build must include
   it), and `open` is a setting that is false unless set.
3. Schedule `expireNotes({ store, now: Date.now, log })` once a day.
4. Limit the number of requests for each address and answer 429.
5. Check the host's own log settings: it sees the sender's address with every request. Check
   that the database's logs and backups do not keep statement parameters or deleted rows
   longer than 90 days.

## Tests

`npm test` (Node 22.18 or later), no install needed.
