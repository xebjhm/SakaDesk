# Known Bugs

## Open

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

### An earned anniversary card could lock again (0.5.0)
After a subscription ended, an anniversary card you had already earned in a
member's binder could show as locked again, because the binder then counted
only up to her last message. The binder now counts up to the later of her
last message and the last day SakaDesk saw your subscription running, so a
card you earned while SakaDesk saw it running stays earned. Where SakaDesk
has not yet recorded a day it saw the subscription running, the binder still
counts up to her last message, as before, until it records one.

### A group could show "session expired" at startup although you were signed in (0.4.2–0.5.0)
When several groups renewed their sign-in at the same moment at launch, one
of them could show as expired on the left rail although its sign-in had just
been renewed, and the mark stayed until SakaDesk was restarted. What made the
Windows credential store answer with the earlier sign-in right after the new
one was saved is not known. SakaDesk now checks what it stored and corrects it,
and while a sign-in is still being renewed it shows no mark and looks again
on its own. The mark is shown when a sign-in has ended.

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
