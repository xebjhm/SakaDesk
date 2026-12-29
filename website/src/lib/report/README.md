# The report receiver

`POST /api/report` takes a report the SakaDesk app sends when a person presses Send, and
files it as an issue in a private GitHub repository through a GitHub App. It keeps nothing
itself. The route is `src/pages/api/report.ts`; the logic is in this folder; the tests are
in `tests/report/` (`npm test`, Node 22.18 or later).

**Without its configuration it answers 503 and calls nobody.**

## Request

`POST`, `Content-Type: application/json` (UTF-8), `User-Agent: SakaDesk/<version>`, at most
49,152 bytes, one JSON object with exactly these keys:

| Key | Rule |
|---|---|
| `schema` | the number 1 |
| `kind` | `problem` or `idea` |
| `area` | `messages`, `blogs`, `memories`, `backup`, `sign_in`, `app`, `other` |
| `text` | not blank, at most 4,000 code points |
| `contact` | optional; 1 to 200 code points |
| `app` | `version` and `sdk`: each 1 to 32 of letters, digits, `.`, `+`, `-` |
| `os` | `name` (1 to 32) and `release` (1 to 64): letters, digits, space, `.`, `_`, `+`, `-`, `(`, `)` |
| `locale` | `en`, `ja`, `zh-TW`, `zh-CN`, `yue` |

An unknown key, a key written twice, and half of a surrogate pair are refused. The user
agent rule keeps crawlers out. It is not a security control: anyone can send that header.

## Answers

JSON, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, no CORS header. No
answer repeats anything from the request.

| Status | Body | When |
|---|---|---|
| 201 | `{"ref": "R-XXXXXX"}` | filed, or the same bytes were filed in the last 24 hours |
| 400 | `{"error": "invalid"}` | not JSON, a rule above broken, another user agent |
| 405 | `{"error": "method"}` | not `POST` |
| 413 | `{"error": "too_large"}` | over the limit, declared or real |
| 415 | `{"error": "media_type"}` | not `application/json` in UTF-8 |
| 503 | `{"error": "closed"}` | not configured, the daily cap, GitHub refused or was too slow, anything unexpected |

Two answers do not come from this code. The host's firewall answers 429. Astro's origin
check (`security.checkOrigin`) answers 403 in plain text, before the route runs, to a
cross-origin `POST`, `PUT`, `PATCH` or `DELETE` with a form or `text/plain` type or with no
type at all.

The reference is made from the SHA-256 of the exact bytes, so the same report always has
the same one.

## Limits

- 8 seconds for the whole request; the app waits 10. No retry.
- `REPORT_DAILY_CAP` reports in 24 hours, 100 at most: one page of GitHub's list is read, and
  it holds 100. Every issue created in the repository in that time counts, open or closed,
  whatever its labels. Keep the repository for reports only.
- Two requests with the same bytes at the same moment can both be filed: there is no lock.
- A time-out while the issue is being created can answer 503 although GitHub filed it.
  Sending the same bytes again then finds it.

## Configuration

Read from the environment at run time. A change takes effect with the next deployment.

| Name | Value |
|---|---|
| `REPORT_GITHUB_APP_ID` | the App's numeric id (not the client id) |
| `REPORT_GITHUB_INSTALLATION_ID` | the installation's numeric id |
| `REPORT_GITHUB_REPO` | `owner/name` of the **private** repository |
| `REPORT_GITHUB_APP_PRIVATE_KEY` | the App's RSA key as PEM, with line breaks or with `\n` |
| `REPORT_DAILY_CAP` | optional; 1 to 100, anything else means 60 |

**The repository must be private.** GitHub names it, with its `private` flag, in the answer
that carries the installation token. Unless that answer names exactly the configured
repository and says it is private, the request ends with 503 (`not_private`), and nothing
is listed or filed.

## The log

One JSON line per request: `event`, `outcome`, `status`, `github_status`, `step`, `bytes`
(null when the body was not read to its end), `ms`. Never the body, the text, the contact,
the reference, the user agent, an address, a header or a configuration value. The host
keeps its own request log, which this code does not control.

Outcomes: `filed`, `repeat`, `refused`, `not_configured`, `cap`, `deadline`, `network`,
`github_refused` (see `github_status`), `github_answer` (not the expected JSON),
`not_private` (see above), `unexpected`.

## Setting it up

1. A private repository for reports only, with issues on.
2. A GitHub App with the repository permission Issues (read and write), no webhook,
   installed on that repository only.
3. The values above in the host's environment, then a new deployment.
4. Labels are for the owner's reading only; nothing here depends on them. GitHub's
   documentation does not say whether it creates missing ones, so make them beforehand:
   `report`, `kind:...`, `area:...`, `lang:...`, `has-contact`.
5. The firewall: a rate limit by address on `/api/report`, a deny rule for it kept ready, and
   no browser challenge on it.

After the deployment, check in this order:

1. The home page still loads, and `GET /api/report` answers 405 with
   `{"error": "method"}`. This is the site's first function: if the host served the old
   static folder instead, both would show it.
2. A test report answers 201, and its issue is in the private repository.
3. The same bytes again answer the same reference, and there is still one issue.

## Runbook

- A flood or a mistake: switch on the firewall's deny rule for `/api/report`.
- The key may have leaked: delete it in the App's settings, make a new one, set it in the
  host's environment, deploy again. It reaches only what the App is installed on.
- A person asks for their report to be removed: find the issue by its reference, delete it.
