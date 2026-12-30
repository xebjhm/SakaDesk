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

Some answers do not come from this code and are not in this form. For example:

- 429 from the host's firewall, once the rule below exists;
- 413 from the host, for a body above its own limit (4.5 MB);
- 5xx from the host, when the function fails or cannot start;
- 403 from the adapter, to a request with an `x-astro-locals` header;
- 403 from Astro's origin check (`security.checkOrigin`), before the route runs, to a
  cross-origin `POST`, `PUT`, `PATCH` or `DELETE` with a form or `text/plain` type or with
  no type at all.

The reference is made from the SHA-256 of the exact bytes, so the same report always has
the same one.

## The issue

The title and the labels hold only the reference and checked values. The body is a table of
facts, then the person's text, then the contact when there is one. The text and the contact
are each an indented block: four spaces before every line. Such a block has no closing line
that a text could imitate, so Markdown, mentions and HTML in it stay plain text. A code fence
would not do: GitHub's renderer remembers a fence's length only up to 255.

## Limits

- 8 seconds for the whole request; the app waits 10. No retry.
- `REPORT_DAILY_CAP`: once the repository holds that many issues created in the last 24
  hours, open or closed, whatever their labels, no more are filed. It can be 100 at most,
  because one page of GitHub's list is read. Keep the repository for reports only.
- The cap is not exact. Requests that arrive together can pass it by as many as were on
  their way.
- Anyone who sends that many valid reports closes the channel until they age out. This is
  accepted: the app then offers to copy or save the report, or to post it on GitHub.
- Two requests with the same bytes at the same moment can both be filed.
- A time-out while the issue is being created can answer 503 although GitHub filed it.
  Sending the same bytes again within 24 hours then finds it.

Known differences from the app: a text of nothing but U+FEFF passes the app's check and is
refused here with 400.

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

Outcomes: `filed`, `repeat`, `refused`, `not_configured`, `cap`, `deadline`, `network` (no
connection, or it broke before the answer was read), `github_refused` (see `github_status`),
`github_answer` (not the expected JSON), `not_private` (see above), `unexpected`.

## A weakness of the installed adapter

`@astrojs/vercel` 8.2.11 lets any caller replace the path of a request, with the header
`x-astro-path` or the query value `x_astro_path` (CVE-2026-33768, GHSA-mr6q-rp88-fx84). The
build sends `/api/report`, `/_image` and `/_server-islands/...` to one function, and the host
may also serve that function under its own name, `/_render` (not tried on the real host). So
a request to `/_image?x_astro_path=/api/report` reaches this endpoint, while the firewall
sees `/_image`. **With this adapter no firewall rule that goes by the path `/api/report` is
dependable.** What the code itself checks (shape, size, the private repository, repeats, the
cap) still applies to such a request. The code cannot see the query form, so it does not
try to close this.

There are two ways to deal with it:

- Move the site to a fixed adapter before the endpoint goes live. This one is fixed in
  10.0.2, a later related one in 11.0.3. It changes the site's framework version and is the
  owner's decision.
- The firewall rules below. The one that limits reports does not go by the path at all.

## Firewall rules

1. Deny every request that has the header `x-astro-path` or the query key `x_astro_path`. The
   site uses neither.
2. Limit requests whose method is `POST` and whose user agent starts with `SakaDesk/`, on any
   path, to 5 in 10 minutes for each address, and answer 429. The code refuses every request
   without that user agent whichever path it came by, so this limit covers every request the
   code would go on to work for, and the path override cannot avoid it. It must not be a
   limit on every `POST`: the pages' visit statistics also post to the site.
3. Deny paths that start with `/_image`, `/_server-islands` or `/_render`. The static pages
   need none of them, and `/_image` spends computing time for any caller.

Rules 1 and 3 narrow the ways into the function; whether the firewall also catches a key
written in another form (`x%5Fastro%5Fpath`) is not known, so they are not counted on. Rule 2
is the one that holds whatever the path. The limit is counted for each region of the host, so
it can be passed across regions.

The same condition as rule 2 with the action "deny" switches the endpoint off at once, with
no deployment.

No rule may show a browser challenge to the app's `POST`: the app is not a browser.

## Setting it up

1. Decide about the adapter (above).
2. Make a private repository for reports only, with issues on. **If it is made public later,
   every report already in it is published.**
3. Everyone who watches it sets its notifications to web only. A mailed notification carries
   the issue's text and contact, and stays after the issue is deleted.
4. Make the labels: `report`; `kind:problem`, `kind:idea`; `area:messages`, `area:blogs`,
   `area:memories`, `area:backup`, `area:sign_in`, `area:app`, `area:other`; `lang:en`,
   `lang:ja`, `lang:zh-TW`, `lang:zh-CN`, `lang:yue`; `has-contact`. A `v<version>` label comes
   with each version of the app. Labels are for the owner's reading only; nothing here
   depends on them. GitHub's documentation does not say whether it creates missing ones.
5. Make a GitHub App with the repository permission Issues (read and write) and no webhook.
   Install it on that repository only.
6. Set the firewall rules.
7. Set the values above in the host's environment **for Production only**: a preview
   deployment that has them files real issues. Store the key as the host's secret type. Then
   deploy.
8. Do the checks below.
9. Last, give the app the endpoint's address.

## Checks after the deployment

1. The home page loads, and `GET /api/report` answers 405 with `{"error": "method"}`. If the
   host served an old static folder instead of the build's output, these would show it.
2. A test report answers 201, and its issue is in the private repository.
3. The same bytes again answer the same reference, and there is no second issue.
4. A test report whose text has a line of 300 backticks, and after it a mention, a link and a
   heading, shows all of them as plain text in the issue.
5. `/_image`, `/_server-islands/x` and `/_render` are denied, with no key at all.
6. `/?x_astro_path=/api/report` is denied, and so is a request to the home page with the
   header `x-astro-path`. Try the key written as `x%5Fastro%5Fpath` too, which the adapter
   reads as the same key, and note the result: if it is not denied, rule 1 does not cover
   that form and rule 2 is what stands.
7. With one of the four settings removed and the site deployed again, a report is answered
   503. Then put the setting back and deploy.
8. Last, because it uses up the limit for ten minutes: with the app's user agent, more than 5
   `POST` requests in 10 minutes are answered 429, and a page of the site still loads and
   counts its visit meanwhile. Send the bytes of check 2 again for this, so that no further
   issue is filed.

## Runbook

- To switch the endpoint off: suspend the App's installation on GitHub. Every report then
  ends in 503 on every deployment, and the app shows its other ways. Setting rule 2 to "deny"
  also works at once. Removing one of the four settings and deploying again closes the site's
  public address only: an earlier deployment keeps the values it was built with and stays
  reachable at its own address, unless the host protects those addresses. A deny rule for the
  path `/api/report` is not enough with the installed adapter.
- The key may have leaked: delete it in the App's settings, make a new one, set it in the
  host's environment, deploy again. It reaches only what the App is installed on.
- A person asks for their report to be removed: find the issue by its reference, delete it.
  Mails already sent about it stay.
