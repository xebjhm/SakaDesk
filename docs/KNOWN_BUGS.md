# Known Bugs

## Open

### An earned anniversary card can show as locked again
After a subscription ends, an anniversary card you had already earned in a
member's binder can show as locked again, because the days together are
counted again from the days her messages reached you.

### The poster's sentence search can miss a sentence with your nickname
In the year poster's sentence picker, searching for your nickname can miss
some sentences that contain it. Search for another word of the sentence
instead.

### A saved Year map poster can break one label differently in Japanese
With the app in Japanese, the busiest day's label on the Year map poster may
wrap at a different place in the saved image than in the preview.

### The year recap has not been checked with Narrator
The recap's pages are labelled for screen readers, but listening to the whole
story with Windows Narrator has not been tested yet.

## Resolved

### A group could show "session expired" at startup although you were signed in (0.4.2–0.5.0)
When several groups renewed their sign-in at the same moment at launch, the
Windows credential store sometimes answered a read right after a save with
the session from before the renewal (3 of 15 such launches in the debug
logs). SakaDesk then reported that group's sign-in as expired, kept the old
session for several minutes, and the left rail kept the mark until restart.

Fixed in 0.5.1:

- The app no longer trusts a stale read. Every read, save and delete of a
  stored session goes through one serialised store
  (`backend/services/session_store.py`). It remembers the session it saved,
  and a later read that returns an older one is corrected: the saved session
  is written back and used.
- It verifies its saves. Each save is read back; a mismatch is saved once
  more and logged.
- The rail checks again. A sign-in that is still being renewed shows no
  mark, and the status is checked again after 65 s, 2 min, then every
  5 min and when the window comes back into view, so a later renewal (or a
  session that really ended) shows up without a restart.

Not known: why the store returned the earlier value. Offline probes on the
same Windows machine did not reproduce it. If it happens again, the
breadcrumbs `credential_readback` and `credential_store_stale` record it
(expiry times, short fingerprints, and `read_is`: the service's previous
token, another service's token, or neither), never the token itself.

### A chat could stay frozen if its last page was exactly 200 messages
If a chat was synced from its very first message, its whole history was an
exact multiple of 200 messages, and the member posted nothing new, sync for
that chat kept failing until the member posted again. Fixed by updating the
sync library (pysaka 0.4.5).

### Some chats stopped receiving new messages (0.3.2–0.3.3)
Chats whose sync position sat at their oldest message (often official group
channels, or members whose history starts at your subscription date) failed
on every sync and froze. Fixed by updating the sync library (pysaka 0.4.4);
missed messages are filled in on the next sync.

### Lapsed subscriptions stayed "online" (0.3.2–0.3.3)
Sync stopped checking subscriptions you didn't renew, so they never moved to
the offline section. Sync checks them again.

### Auto-expand/collapse for transcriptions and translations
Message transcriptions and translations expand when they finish and collapse
when you scroll away or switch conversations. Blog translations now behave the
same, with a show/hide toggle on the "✓ translated" badge.

### Copying a blog image to the clipboard failed
Only blog images not backed up locally (blog full backup off, the default)
failed, because the official image server blocks direct in-app downloads.
Copy now fetches them through the app, like Save.

### Subscription streak wording
The streak line (購読して 128 日間！) was assembled from separate fragments. Each
language now has one natural sentence (メンバーシップ継続 128 日！).

### Three-dot menu in the fullscreen video player not showing
The menu was rendered outside the fullscreen element; it is now rendered inside
the player while fullscreen.

### Window size and position not restored after upgrade/reinstall
Window geometry is now stored in `settings.json` in the app data folder (a
legacy separate file is migrated once), so it survives upgrades and reinstalls.
Since 0.5.0 the size is also right at any Windows display scale: the saved
bounds are device pixels and are applied in the form's `Load` event (see
`window_placement.py`), and a maximized window reopens maximized.

### Interrupted initial sync could strand message media
If the initial sync was interrupted (app closed, network drop, crash) partway
through downloading a batch of message media, the sync cursor could advance
past messages whose images/videos never finished downloading, permanently
skipping that media on future syncs. This is now prevented: the sync cursor
is held behind any message whose media has not been confirmed on disk. For
members affected before this fix, use **Settings → Sync → Verify & fix
media** to scan for and re-download any missing media.
