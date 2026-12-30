# App usage notes: design

Date: 2026-12-30. Status: written for the owner's review; nothing is built.

## Scope

The owner decided on 2026-12-30 to collect app usage only. Data about fans (which members
someone follows, for how long) is not collected. An earlier design for that is in this branch's
history (commit 7833da56). It was set aside because too few people use the app for the figures to
mean anything, and because most of those facts stay on each PC and can still be asked for later.

**What this is for:** to know which versions are in use, which features matter, and which
problems happen without anybody reporting them. Nothing here is meant for publication.

## The note

One small note a week from each PC that takes part:

| Field | Values |
|---|---|
| `version` | The app's version |
| `windows` | 10, 11 or other |
| `language` | One of the app's five languages |
| `features` | Used at least once that week: chats, blogs, search, Memories, year recap, translation, transcription. Switched on: blog backup, incoming call, notifications, tray, start with Windows |
| `problems` | Happened at least once that week: page crash, failed sync, sign-in lost, sign-in not kept, settings unreadable, damaged file recovered, unfinished update |

Every field is a choice from a fixed list. There are no counts, times, free text or error
messages.

**Never in it:** members, groups, messages, blogs, search words, names, accounts, file names or
paths, or anything that identifies the PC, the Windows account or the person.

## How it works

- **Off until the user turns it on.** While it is off, nothing is noted down for it either.
- **The week's flags** are kept in one local file as yes/no values.
- **Each note has its own random number.** The receiver uses it to count a repeated note once and
  to delete it on request. Two notes from one PC share no number, so they cannot be linked
  by it.
- **Sent once**, in the following week, 2 to 30 minutes after the app first runs in it. (A moment
  spread over the whole week would leave out people who open the app rarely.) If that fails, it is
  tried again with the same number until that week ends, then dropped. The user sees no message.
- **Nothing is sent** in development or test runs, during shutdown, or while no receiver address
  is set.
- **The log** says sent, skipped or failed with a reason code, never the content or the number.

## What the user sees

- **One invitation**, a dismissible card with two equal buttons, 14 days after the first completed
  sync of a version that has a receiver address. "Not now" is final. No reminder and no reward.
- **Settings, new Privacy tab**: the switch, what it is for, this week's note exactly as it would
  be sent, the notes already sent, and "Turn off and delete".
- **Turn off and delete** asks the receiver to delete this PC's notes that still exist and
  empties the local file. When the PC is offline, the request waits and the page says so.
- Adding a field asks for agreement again.
- Five languages, reviewed for Japanese tone.

## The receiver

A small service in a new folder `receiver/`, deployed as its own project. The website stays static
(`website/src/lib/report/README.md` says why).

| Route | Does |
|---|---|
| `POST /v1/notes` | Checks a note against the fixed lists and stores it once |
| `POST /v1/forget` | Deletes the notes whose numbers it is given |
| `GET /v1/state` | Whether notes are accepted. Read only by apps that take part; no answer means "do not send" |

- It stores a hash of the number, the week and the fields. No address, no User-Agent, no time.
- Notes are deleted after 90 days. Weekly totals per version and field value are kept.
- The app and the receiver read one file with the allowed values.

## Limits

- The host sees the sender's address with every request, as any website does. The design does not
  store it; the host's own log settings must be checked before opening.
- With few people taking part, a rare combination of fields could point to someone we know. It
  would show their app version and features, nothing about members.
- Whoever takes part is not a random sample, so shares are hints and not measurements.
- The texts must not say "anonymous".

## Building it

| Step | Result | Leaves the PC |
|---|---|---|
| 1 | The allowed values, local flags, note, switch, sending, deleting, Privacy tab, invitation. Hidden while no address is set | Nothing |
| 2 | The receiver and its tests, not deployed | Nothing |
| 3 | **Owner:** choose and open the hosting and database; trial with a test build | Test data |
| 4 | **Owner:** the release that opens it. README, website privacy text in four languages, privacy policy and changelog change in the same release | Notes of people who agreed |

Until step 4 the public statement "the app collects no usage data" stays true and unchanged.

Tests pin: nothing sent or noted down while off or without an address; the preview equals what is
sent; only listed values pass; a repeat counts once; deleting works or says it is waiting; logs
hold no content.

## Open before step 4

1. A contact address and a responsible name for the privacy policy.
2. Hosting, the region of the database, and the host's log settings.
