# Collecting community statistics: design

Date: 2026-12-30. Status: written for the owner's review; nothing is built. Scope set by the
owner on 2026-12-30: build the collection into the app first, collect what is valuable, and
decide how to use it later. This document does not design a public page.

## Decided

| Decision | By |
|---|---|
| Collection comes first; publishing is a later discussion | Owner |
| Records travel separately, at most one member in each. A user's list of members is never sent or stored as a list | Owner |
| Off until the user turns it on | Proposed, stated to the owner, open to objection |
| The invitation names possible public totals as a purpose | Same |
| The receiver is separate from the website | Same |
| Yodel is left out of the first version: it has no member roster | Same |

## What is collected

Two parts with a switch each. They share no value and never travel together.

### Part A: the fan record, once a month

Everything is worked out on the PC by fixed rules, from data the app already holds.

| Record | Holds | At most per month |
|---|---|---|
| `member` | One member followed now; days together as a band; marked as oshi (yes/no); written to (yes/no) | 10 |
| `generation` | One generation of one group with a followed member | 5 |
| `follow` | How many members are followed, as a band; which of the three groups | 1 |
| `longest` | The longest "days together" among them, as a band | 1 |
| `since` | How long ago the earliest first day in the archive is, as a band | 1 |
| `first` | The member followed first | 1 |
| `letters` | Letters sent, as a band | 1 |
| `archive` | Messages kept, as a band | 1 |
| `stars` | Favourite messages, as a band | 1 |
| `keeps` | Whether messages of a graduated member are kept | 1 |

Bands (closed lists):

| Field | Values |
|---|---|
| days together | under 3 months, 3 to 12 months, 1 to 2 years, 2 to 4 years, 4 years or more, unknown |
| `since` | under 1 year, 1 to 2, 2 to 4, 4 to 6, 6 years or more |
| members followed | 0, 1, 2 to 3, 4 to 6, 7 or more |
| letters, stars | 0, 1 to 9, 10 to 49, 50 or more |
| messages kept | under 1,000, 1,000 to 9,999, 10,000 to 49,999, 50,000 or more |

Rules:

- A `member` record needs strong evidence: the service states the subscription as active, the
  room is a one-to-one room, the member is in the roster, and the last successful sync is at
  most seven days old. Otherwise the record is skipped, with a reason code in the log.
- "Days together" is the count the memoir shows. It is an estimate that never exceeds the
  calendar, which is enough for bands this wide.
- `first` is sent only when every first day in the archive rests on a welcome message.
  The roster lists no first- or second-generation Nogizaka members, so a fan who began with one
  of them sends no `first` record.
- `oshi` describes followed members only. An oshi who is not followed now is not reported.
- With more than ten members followed, or more than five generations, a draw keyed by the
  local secret picks which are sent. `follow` still carries the true band.
- A member is named by service and official blog id (`data/members/*.json`), which are unique
  within each group today. No name is sent. The backend reads the same files as the front
  end, so they must be added to the packaged app.

### Part B: the app record, once a week

| Field | Values |
|---|---|
| `version` | The app's version |
| `windows` | 10, 11 or other |
| `language` | One of the app's five languages |
| `features` | Which of these were used that week: chats, blogs, search, Memories, year recap, translation, transcription, blog backup, incoming call, notifications, tray, start with Windows |
| `problems` | Which of these happened that week: page crash, failed sync, sign-in lost, sign-in not kept, settings unreadable, damaged file recovered, unfinished update |

It holds nothing about members, groups, messages or the account. The app keeps this week's
flags in its local state, as yes/no values without times, and only while part B is on.

### Never collected

- Message text, photos, voices, videos, letters, search words, notes, file names or paths.
- Names, nicknames, e-mail addresses, account or room ids, sign-in data, anything that
  identifies the PC or the Windows account.
- Exact dates and exact counts.
- That a subscription ended, for any member; read or unread state; how often or when a member
  writes.

## How a record travels

- **A token per record.** Turning part A on creates a random secret that stays on the PC. A
  record's token is `HMAC-SHA256(secret, kind | period | subject)`. The receiver stores only a
  hash of the token. It can refuse a repeat; it cannot see from the token that two records
  came from one PC, or follow a PC from one month to the next. Part B has its own secret.
- **One record per request**, on a new connection, without cookies, with a fixed User-Agent
  and one body size. The member id is in the body, never in the address.
- **Always 24 requests a month for part A.** `cover` records, which the receiver discards,
  make up the difference to the real ones. Otherwise the number of
  requests would show how many members someone follows. 10 + 5 + 8 records fit in 24.
- **Spread out in a drawn order**, between the 2nd and the 20th, at most one per random 10 to
  40 minutes while the app runs. What is unsent at the end of the month is dropped. Part B's
  one record goes out at a drawn time in the week after the one it describes.
- **Built when sent**, from the latest sync, by the same function that fills the preview.
- **Failure is quiet.** No message to the user. A record is tried again with the same token at
  its next turn, which the receiver counts once.
- **Every path is logged** as sent, skipped or failed with a reason code, never with the
  member, the token or the body.
- Nothing is sent in development or test runs, during shutdown, or without a receiver address.

## What the user sees

- **One invitation**, a dismissible card with two equal buttons, 14 days after this version's
  first completed sync. "Not now" is final; the switches stay in Settings. No reminders, no
  reward, no feature reserved for people who take part.
- **It says why**: to understand how SakaDesk is used and to describe its users as a whole, and
  that totals may be published one day. Without that sentence, publishing later would need
  everyone's agreement again.
- **Settings, new Privacy tab**: a switch for each part; the exact records in readable lines
  with the raw data beside them; a tick per member to leave that one out; a list of what was
  sent; and "Leave and remove".
- **Leaving** asks the receiver to delete the records that still exist, then destroys the
  secret and the list. When the PC is offline this waits and the page says so. Records already
  added to totals cannot be taken out, and the page says that before joining.
- A new kind of record or a new purpose asks for agreement again.
- All text in five languages, reviewed for Japanese tone.

## The receiver

A small service of its own in a new folder `receiver/`, deployed as its own project. It is not
part of the website, which stays static (`website/src/lib/report/README.md` says why).

| Route | Does |
|---|---|
| `POST /v1/records` | Checks one record against the shared schema and the roster; stores it once |
| `POST /v1/forget` | Deletes the rows for the tokens it is given |
| `GET /v1/state` | Whether each part is open, and the accepted schema. Read only by apps that take part. No answer means "do not send" |

- A row is `(token hash, period, kind, values)`. No address, User-Agent or arrival time is
  stored, and request bodies are not logged.
- 35 days after a period ends its rows are folded into totals per combination of values and
  deleted. Since each row stands alone, totals keep everything the rows could answer.
- One counter per kind and day shows sudden floods. It names no member.
- The app, the preview and the receiver read one schema file. The receiver rejects any value
  that is not on its lists.

## Limits to be honest about

- **Few participants, little cover.** The separation of records protects a user among many.
  With a handful of people taking part, whoever runs the receiver could guess who sent what.
  The latest installers have been downloaded only a few times each (3 to 23), tests included.
- The host sees the sender's address with every request, as any website does. The design does
  not store it; that rests on our code and the host's own log settings, not on mathematics.
- "Leave and remove" shows the receiver which rows belonged together, at the moment they are
  deleted.
- "People who follow A often follow B" cannot be answered, for past months either. Sampled
  pairs can be added later, with new agreement.
- Fake records cannot be fully prevented without identifying people. This matters once
  figures are published.
- The figures describe SakaDesk users who took part, never all fans.
- The texts must not say "anonymous" or "cannot be traced".

## Building it

| Step | Result | Leaves the PC |
|---|---|---|
| 1 | Schema, roster in the backend, record builder, weekly flags | Nothing |
| 2 | Privacy tab, invitation, sender, leaving. All hidden while the receiver address is unset, as with the report's Send button | Nothing |
| 3 | The receiver and its tests, not deployed | Nothing |
| 4 | **Owner:** choose and open the hosting and database. Then a trial with a test build and invented data | Test data |
| 5 | **Owner:** release with the address set. In the same release: README, website privacy text in four languages, a privacy policy, changelog | Records of people who agreed |

Steps 1 to 3 can be merged and released without changing what the app does or what the
website and README promise ("the app collects no usage data").

Tests pin: nothing is sent while off or without an address; the preview equals what is sent;
only listed values pass; always 24 requests; never two records or two members in one request; leaving deletes or
says it is waiting; logs hold no member and no token.

## Open before step 5

These do not block steps 1 to 3.

1. A contact address for the privacy policy, and who is named as responsible.
2. Hosting, the region of the database, and the host's log settings.
3. Users who are minors: whether the invitation needs an age line.
4. Whether to have the privacy policy looked at by a professional. Advisable, since users in
   Japan, Taiwan and the EU may take part. Not legal advice.
