# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **SakaDesk says what the first sync needs before it starts.** The setup
  screen now explains what the time depends on, that the sync can be left
  running, and how much room the drive has.
- **A hint appears when a sync has been quiet for a while**, so a slow
  connection no longer looks like a frozen app. The sync screen also shows
  which step it is on and, while it reads, how many messages it has read.
- **A sign-in that does not go through says why.** SakaDesk tells a closed
  window, a slow page and a lost connection apart, and says beforehand when
  Google Chrome is missing, with a link to get it.
- **"Report a problem or idea" is offered where things can go wrong**: on the
  sync screen, after a sign-in that did not work, and when the save folder
  cannot be found.
- **A screen for a save folder that cannot be found.** When the drive is
  unplugged or the folder has moved, SakaDesk says so and lets you try again
  or choose another folder.
- **A report can carry diagnostics.** They tell about this PC, how the sync
  stands, recent errors and what SakaDesk was doing, and all of it is shown to
  you before anything is done with it. Sign-in details, message text, your
  nickname and folder paths are taken out first.

### Changed
- **The first sync stays on its own screen until it is done.** Before, it
  could be closed half-way, which left an app with missing messages. If
  something stops it, the screen offers to try again, sign in again, sign out
  of that group or quit.
- **Diagnostics shows more about this PC and the sync**, including the last
  crash if one is recorded. The screen is now in your language.
- **When a setting cannot be saved, the notice offers "Report a problem or
  idea"**, so you can tell us about it right there.

### Fixed
- **An empty Messages list says why it is empty**: not signed in yet, still
  syncing, or nothing found for the account, each with the next step.
- **A sync that was interrupted carries on where it stopped.** Closing the
  app or losing the connection no longer sends a long first sync back to the
  start. Rooms already read are kept, and files still missing are fetched
  first the next time.
- **A full drive stops the sync at once.** Before, it kept going and ended
  with rooms left out; now it stops and says the drive is full.
- **A lost connection stops the downloads** instead of failing every
  remaining file one by one. The next sync picks them up.
- **A blog backup that is stopped keeps the list of posts it had found**, so
  the next backup does not look them all up again.

## [0.6.2] - 2027-01-01

### Changed
- **A maintenance release.** Nothing in the app changes; it only renews the
  place SakaDesk gets its updates from.

## [0.6.1] - 2027-01-01

### Added
- **You can copy her words.** Message text, translations and voice transcripts
  can now be selected and copied with Ctrl+C. Or right-click a message and
  choose "Copy text"; in Memories the same menu also takes you to the chat.
- **A short tour shows new users where things are**, lighting up each control in
  turn. It can be watched again from Settings or the gear menu, and each media
  viewer shows its keyboard shortcuts the first time it opens.
- **Groq can be used for transcription and translation, on trial**, as well as
  Gemini. It also has a free plan and normally does not keep what you send, but
  it has not been used much here yet, so please report anything odd. SakaDesk
  stores a key for each, so you can switch in Settings without typing it again.

### Changed
- **"View in chat" is everywhere a message is shown.** Every message in
  Memories (day pages, favourites, cards, the radio, today's pull and more)
  and every photo or video opened from a chat or from Favourites can now take
  you straight to that message in the chat. A month's cover in the album has
  it too, and so does the year recap: on a page with several of her messages
  the button lists them so you can pick one. A letter you sent now opens the
  chat at the letter itself. Arriving this way stays quiet: a voice message
  still waiting unread in that chat does not ring as a call.
- **Copying and saving work the same everywhere.** Where SakaDesk offers them,
  a voice message can now be copied like a photo or video, the D key saves a
  photo or voice message as it does a video. Photos and videos on a gacha card or in a month of the memoir open
  in the full viewer, and the radio's voice on air can be saved or copied too.
- **The Gemini model keeps itself up to date.** Settings → AI now offers
  "Automatic", which uses Google's newest Flash-Lite model and names it. You
  can still pick a Flash or Flash-Lite model from the list, which now comes
  from Google. If you used Gemini 3.1 Flash-Lite, you are moved to Automatic; if
  you used 3.5 Flash, to 3.6 Flash.
- **Settings → AI links to Google's own pages for limits and prices.** The
  figures shown before could be out of date without notice.

### Fixed
- **"View in chat" stays on the message it opened.** In a chat opened for the
  jump, photos loading above could push the message out of view.
- **Full screen works for videos.** The full-screen button and the F key did
  nothing in the app. They now fill the whole screen, and Esc or F brings the
  window back.
- **The tour's "keep the messages you like" step lights a whole message.** It
  could light a thin strip of a message at the bottom edge.
- **Video shortcuts keep working after you use the progress or volume bar.**
  Space, M and the arrow keys used to stop until the picture was clicked again.
  In the voice list, the left and right arrows now skip five seconds as the
  buttons say.
- **Photos and videos open everywhere in Memories.** In "By member", "Same day
  over the years" and the strip around a favorite, they looked clickable but
  did nothing.
- **A star appears beside a message when you point at it**, so adding a
  favorite no longer needs a right-click, and a short note confirms it. In the
  favorites list you can now go back to the message in the chat or remove it.
- **Esc in search closes only the open list**, not the whole search, and
  Ctrl+K works with Caps Lock on.
- **A Traditional Chinese system starts in Traditional Chinese.** It could
  start in Simplified when the installer had not set a language.
- **You are told when something could not be done.** Opening a member's
  images, removing a blog backup, setting a chat background and loading more
  search results used to fail without a word.
- **A loading sign no longer shows up late now and then.** It should appear
  after a moment, but could stay blank for about three seconds. In the same way,
  a very long wait could go without its explanation or Cancel button.
- **Kaomoji and new emoji no longer turn into boxes.** Faces such as
  ( ･᷅-･᷄ ), letters borrowed from rare scripts, and emoji newer than your
  Windows now show as the member wrote them, in messages, notes, blogs and
  Memories. A saved year poster also keeps a kanji or kana with a rare mark.
- **A kaomoji stays in one piece in the year recap.** On the sentence page and
  the year poster, a face such as ( ¨̮ ) is no longer split between two
  columns.
- **"My year" saves the way it looks.** On a screen scaled above 100 %, the
  heading of the saved image broke in two and ran into the year. Its dots are
  now round as well. The date on a year poster could break the same way.
- **Transcripts no longer jump ahead after the first minute.** A sentence
  spoken at 1:09 could be marked 1:49, so its subtitle came late and tapping it
  led to the wrong place. For a transcript you already have, press the redo
  button beside its title to get correct times.
- **A mistyped Gemini API key is now reported as a wrong key.** Test connection
  used to say that the provider could not be reached.

## [0.6.0] - 2026-12-30

### Changed
- **Reporting a problem, or an idea, starts inside SakaDesk.** The entry in
  the gear menu now shows you the whole report before anything leaves your
  PC. You can copy it, save it as a file, or post it on GitHub after a note
  that says what GitHub receives.
- **A report no longer carries logs.** It holds what you write, the kind and
  the place in the app you choose, and a few version details. The menu's two
  entries for issues and feature requests are now one.
- **Translate no longer falls back to English when SakaDesk is in Japanese.**
  The Translate button now appears there only after you choose a translation
  language in Settings. Translations made earlier are kept, and show again
  when you choose the language they were made in.
- **A voice message in a chat keeps playing while you scroll nearby.** It used
  to stop as soon as its message left the view. It now plays on, and stops
  once you have scrolled well past it, up or down.
- **Every earlier copy of a damaged preferences file is kept.** SakaDesk used
  to keep only the five newest copies of the file that holds your preferences
  and Memories notes. It now removes none of them, so a note in an older copy
  stays on your disk.

### Fixed
- **SakaDesk now says so when a sign-in can't be kept.** If Windows can't
  read your sign-ins, the sign-in window tells you. If a new sign-in can't be
  kept, a quiet note afterwards says that you may be asked again the next time
  you open SakaDesk; before, it said the sign-in was saved.
- **A member you favourite while your preferences cannot be read stays a
  favourite.** When SakaDesk could not read your saved preferences at start
  and you tapped the heart on a member meanwhile, that member was dropped
  again once the preferences loaded. The member is now added to your saved
  favourites, and none of them is removed.
- **Favourite members come back after a delayed recovery.** When SakaDesk had
  to finish recovering a damaged preferences file at a later start, the
  favourite members saved before were dropped if preferences had been saved
  again in between. They are now added to the newer ones.
- **Memories keeps your oshi's names when a group's site cannot be reached.**
  A list of members taken from the blogs stored on this PC no longer replaces
  the names SakaDesk had saved, so an oshi missing from that list is still
  recognised. SakaDesk asks the site again a few minutes later, not an hour
  later.
- **A photo, video or voice message that is no longer available stops holding
  up the backup.** When the service keeps refusing a file while others arrive
  normally, SakaDesk stops asking for it after five tries spread over several
  days and counts it as not available from the service. This does not yet cover
  messages from before you subscribed, or pictures in letters.
- **A closed chat room no longer sets off a sign-in renewal.** When a room
  could not be found on the service, SakaDesk used to renew your sign-in and
  ask once more, which could end in a message that you had to sign in again.
- **The profile of a member you are not subscribed to opens without an
  error.** It showed that the number of days in a row could not be loaded. It
  now invites you to start a subscription, as it did before 0.5.2.

## [0.5.2] - 2026-12-29

### Added
- **The year recap is made ready in the background.** In December and
  January, SakaDesk quietly prepares each group's year recap ahead of time,
  so a member's recap opens without the wait for photos to be chosen once it
  is ready. It steps aside while the app is syncing or busy and carries on
  by itself afterwards, and the year's photos get a head start from late
  November.
- **SakaDesk tells you when an update did not finish.** If an update did not
  complete, SakaDesk says so once when it opens, with Try again and a link to
  the download page; an installer that was already downloaded and checked is
  kept, so trying again does not fetch it a second time. Until the update is
  installed, for at most two minutes, opening SakaDesk does nothing yet, so
  that it is not in the way of the installation.

### Changed
- **Year recap notifications arrive once the recap is ready.** The December
  one is no longer lost when the PC was off on December 1: it arrives once,
  on the first day in December that the recap is ready, and not at all if
  you have opened that year's recap since this update. The January one waits
  for the completed year to be ready in the same way.
- **Closing SakaDesk waits for a sign-in that is being renewed.** Closing is
  as quick as before when nothing is going on. If a service's sign-in is
  being renewed, or a sync is writing at that moment, SakaDesk now finishes
  that step first, which can take up to about half a minute.
- **Blog backup rests when the site is busy.** When a group's blog site
  says it is busy or asks for fewer requests, SakaDesk stops asking for an
  hour, and for longer if it happens again, then carries on by itself. A
  post you open yourself is still fetched.
- **Back from a blog post returns to the post you opened.** The blog list
  used to jump back to the top. It now shows the card you came from, and
  keyboard focus returns to it.
- **Changing the translation language clears the translation on screen.** In
  the blog reader, the old language's text no longer stays under the post.
  Press Translate again to show it in the new language; a translation you
  already have is not paid for twice.
- **Removing a group signs it out.** Removing a group from the list now asks
  first, then stops its sync and blog backup and forgets its sign-in on this
  PC, which saka-cli shares. Your backed-up files stay, and a group that is
  not on the list is no longer synced or signed in again in the background.
- **The sync window says how a sync ended.** When a sync shown in its own
  window fails, it gives one plain reason and stays until you close it, with
  Try again where that can help; when you need to sign in again, the sign-in
  window opens instead. When rooms or files were left for next
  time, the window says how many, and the "Last synced" line adds "some left
  for next time".
- **Files the service does not provide no longer hold a sync back.** After
  several tries on different days, SakaDesk stops asking for a photo, video
  or voice file that the service does not provide, and the sync counts as
  complete again. A line under "Last synced" says how many such files there
  are.
- **With an ended sign-in, your saved messages stay readable.** Opening
  Messages shows what is already on this PC instead of the sign-in window.
  Sync now, a second click on Messages or the right-click menu leads to the
  sign-in.
- **A blog translation covers the whole post.** Before, only the first
  paragraph was translated. If some paragraphs come back missing, the
  translation is marked as partial and one button translates only the rest;
  translations of blog posts saved by earlier versions are not reused.
- **Translations follow the app's language when none is chosen.** With no
  target language chosen, translations are made in the language SakaDesk is
  shown in, or in English when that is Japanese, and Settings shows which
  one is in use. English translations of messages made earlier stay on
  screen until you ask for a new one.
- **Settings says what is sent to Google.** Before you turn them on, the
  transcription and translation settings now say that the voice message,
  video or text you ask for is sent to Google together with the member's and
  group's names, and that a video is sent as the whole file.
- **Only one voice message or video plays at a time.** Starting one in a
  chat or the gallery pauses the one that was playing, which keeps its
  place.
- **Search with "Include unread" off leaves out rooms you have never
  opened.** When nothing is found that way, the search window explains that
  unread messages were not searched and how to include them.
- **Blog checks are gentler on the blog sites.** Automatic checks for new
  posts run at most every 30 minutes per group, whatever the sync interval
  is; what you start yourself is not held back. While the checks are
  resting, the blog page says so in one quiet line.
- **Members the app does not know yet are listed under "Other members".** In
  the blog's member list they used to be shown as 2nd generation.
- **Uninstalling lists what "Yes" removes.** The question about removing
  your data now names what goes: settings, sign-ins, Memories notes, the
  search index, logs and more. It removes only SakaDesk's own files, so a
  backup kept inside the app's folder and the settings of saka-cli stay;
  saka-cli shares the sign-ins, so it is signed out too. If something could
  not be removed, the message lists exactly what is left.
- **A crash shows a calm notice.** After a crash, SakaDesk shows a short
  notice in your language with a button that opens the log folder, instead
  of technical text. When Microsoft's WebView2 is missing, it says so and
  links to Microsoft's page.

### Fixed
- **Memories no longer looks empty while your archive folder is out of
  reach.** When the drive or folder that holds your archive cannot be
  opened, the Memories home, member memories, album, calendar, favorites,
  radio, On This Day and day pages now say they could not load, with Try
  again, instead of showing nothing there. They read normally again once the
  folder is back.
- **A deleted archive folder no longer says it could not load for ever.**
  When the folder that held a group's messages, or your whole output folder,
  was deleted or moved while the drive it was on can still be opened,
  Memories now shows that group as empty. A drive that is unplugged or
  asleep still says it could not load, with Try again, until it is back.
- **One member whose messages cannot be opened no longer closes the year
  recap for everyone.** When the same member's messages stay unreadable for
  a while, the shelf of yearbooks and the year's members are shown without
  her, while her own pages and your own year poster still say they could
  not load. Everything comes back as soon as her messages can be read
  again.
- **Birthday and anniversary notifications wait while a group's messages
  cannot all be opened.** Before, such a notification could be set aside
  for good, or arrive in two halves; it now arrives once, as soon as
  everything can be read again that day.
- **Year recap notifications wait while a member's messages cannot be
  opened.** Before, the notification could arrive while one member's
  messages were still unreadable. It now waits until everything can be read
  again.
- **The day's On This Day notification is no longer skipped when messages
  could not be opened.** If nothing could be found for the day because a
  member's messages could not be read at the usual time, the notification
  now arrives later that day, once they can be read, still only once.
- **A note on a member's card no longer comes back beside another
  member's message.** When that member could not be found, the note now
  returns on its own on its anniversary, and a note on that day itself
  keeps that day's words.
- **"My year" waits a moment before saying it could not load.** While a
  sync is running, the year recap's "My year" page now quietly asks once
  more after a few seconds, as the Memories home already does, and opens
  your poster when it is ready.
- **Retry on the Memories home's year recap card keeps your place.** After
  pressing Retry with the keyboard, focus now moves to what replaces it: the
  recap's button when it loads, or Retry again when it still cannot.
- **Saving a year poster says why it stopped when the poster changed.** If
  the poster changed twice while its image was being made, the message said
  the image could not be made. It now says the poster changed meanwhile, so
  trying again is clearly the way on.
- **A past year's recap no longer says "this year" in English.** Its
  slides and the My year poster now say "over the year", "through the year"
  or "the year's", as the Chinese, Cantonese and Japanese recap already do.
- **The ⓘ note no longer covers its own button in a short window.** When
  there is no room above or below it, the note opens beside the button, so
  you can still press it to close the note.
- **Diagnostics says a sign-in is being renewed in your language.** The
  developer diagnostics panel showed that state in English only.
- **Closing the app or cancelling a sync no longer costs you your
  sign-in.** If that happened at the very moment a service's sign-in was
  being renewed, the renewed sign-in could be lost and you were asked to log
  in again. SakaDesk now keeps it.
- **A sign-in that has ended no longer shows as connected.** The status
  could stay on connected after a sign-in had ended, or show a short hiccup
  as a lost sign-in. It now follows what really happened, checks again by
  itself, and asks you to sign in once instead of twice.
- **Your saved preferences are safe when they cannot be read at launch.**
  Before, the default values could be written over them. SakaDesk now leaves
  them untouched and keeps trying until they can be read, and a change that
  could not be saved is sent again instead of being lost.
- **"Check Now" no longer says you are up to date when the check failed.**
  It now says the check could not be completed. An update you were already
  told about also stays on screen after one failed check, and the update
  icon shows an error that happened before the window was reloaded.
- **Stopping a sync no longer loses the length of voice messages and
  videos.** Their lengths, and whether a video has sound, were lost for good
  when a sync was stopped while media was downloading. They are now saved as
  the download goes and filled in by the next sync.
- **Messages from an interrupted sync can be found in search.** What a sync
  had saved before it failed, was cancelled or the app was closed is now
  added to search by the next sync.
- **Searching for more than one word works again.** With "Include unread"
  off, which is the default, a search for two or more words ended in an
  error.
- **Blog search finds English words, and posts that hold both of two
  words.** Before, the words had to appear side by side, and a word in Latin
  letters was often missed.
- **Search results open the right room after a room was renamed.** Some
  rooms had also stopped being added to search because of their names; they
  are added again.
- **Search recovers by itself after a problem.** A search that failed is now
  reported as failed instead of showing no results, an interrupted rebuild
  is finished by the next search, and a damaged search index is rebuilt once
  without touching your messages.
- **Blog photos that failed to download are tried again.** A post with a
  missing photo used to stay that way. SakaDesk now fetches only the missing
  photos on a later backup, a limited number of times, and stops asking when
  the site is busy.
- **Stopping a blog backup stops it.** The backup used to carry on with the
  posts already queued.
- **Older blog posts are no longer missed after an interrupted first
  backup.** When reading a member's list of posts failed part-way, the older
  posts were never fetched afterwards. SakaDesk now remembers that the list
  was incomplete and reads it again later.
- **A blog site that cannot be reached for a moment is no longer read as
  "no posts".** When a site refused a list of posts or the connection
  failed, that used to look like the end of the list, so posts could be
  passed over. SakaDesk now keeps what it has and asks again later.
- **A blog post you open is added to search.** Before, only posts saved by a
  backup could be found.
- **Blog pages no longer show another group's or member's posts.** After a
  quick switch, a slow answer for the previous group or member could appear
  under the new one. Retry in the member and timeline dialogs now really
  tries again, and a blog list that could not be loaded says so.
- **Photos open in a blog post opened from search.** When a post was opened
  from a search result while the group's blog list was still loading for the
  first time, clicking its photos did nothing. They now open the viewer.
- **A blog post no longer keeps another post's "Loading" or error line.**
  Going back to a post you had just read while the next one was still
  loading left "Loading post..." on screen, and after one post could not be
  loaded its message stayed when you moved to another. Each post now shows
  its own state.
- **A blog post from search that cannot be loaded says so.** Choosing such a
  result used to do nothing. The post now opens with a line saying it could
  not be loaded, and Retry.
- **A slow search result no longer replaces the blog post you are
  reading.** When a post chosen in search took long to load and you opened
  another one meanwhile, the late one took its place. The post you opened
  last now stays.
- **The blog list shows its posts when the update worked.** When the first
  load of the list failed but the update beside it brought posts, the list
  kept saying they could not be loaded until you pressed Retry.
- **The count beside a blog post includes a post that just arrived.** After
  an update brought a member's new post, the position shown in the reader
  left it out.
- **Blog photos can be opened with the keyboard.** In the blog reader, Tab
  reaches each photo and Enter or Space opens it; a photo inside a link keeps
  its link.
- **Changing blog post no longer wastes a translation.** A translation that
  was still being made when you moved to another post is kept for when you
  come back, instead of being thrown away after it was paid for.
- **Translation and transcription are no longer paid for twice.** Asking for
  the same message again while the first request was still running started a
  second paid request. An answer that came back cut off or in the wrong
  shape is also no longer saved as if it were complete.
- **A pasted API key with a stray space works.** Spaces and line breaks
  around the key are now removed before it is used.
- **Nothing from the previous room shows in the next one.** While a room
  was still loading, its unread mark, gallery, favourites and open dialogs
  could still belong to the room you had just left, and the gallery's voice
  tab could keep playing the previous room's voice.
- **Muting at volume zero brings your volume back.** After the volume was
  dragged or keyed down to silence, the speaker button used to remember
  silence as your level.
- **Pictures and message lists no longer hold up the app when the archive
  drive is slow.** They were read in a way that could hold up every other
  part of the app while a sleeping drive woke up.
- **A group room no longer stays without a member whose messages could not
  be read.** When one member's messages could not be opened for a moment,
  the room could be remembered without them. It is now read again the next
  time it opens.
- **The calendar no longer marks days whose only messages were
  withdrawn.** When a room's messages cannot be read, the calendar now says
  it could not load instead of showing an empty month.
- **A report no longer carries what you typed unprotected.** Text you write
  in Report Issue, and the text of a crash, now have your Windows user name,
  archive folder and nicknames removed before the browser opens, like the
  rest of the report.
- **A report lists every group you are signed in to.** Before, it named only
  one of them.
- **Logs hold less personal detail.** Sync, blog, search, update and sign-in
  logs now record the kind of error instead of file paths, names and raw
  error text. A problem SakaDesk did not expect is still logged in full.
- **Transcribe and Translate work in group chats.** Before, pressing them in
  a group room did nothing. The gallery, favourites and players there now
  also name the member who sent each item instead of the room.
- **The sync interval menu shows the interval in use.** It now offers 15
  minutes, the default, and shows a saved value even when that value is not
  in the list.
- **Sync messages follow your language.** The steps, speeds and problems of
  a sync no longer appear in English, and messages that could not be written
  to disk are counted as left for next time.
- **A damaged settings file no longer stops SakaDesk from starting.**
  SakaDesk starts with the standard settings, keeps the damaged file, and
  says so in a quiet note at the top of the window. The file that holds your
  preferences and Memories notes is treated the same way: what can still be
  read is carried over and the damaged file is kept.
- **A damaged blog index or transcript is kept, not overwritten.** The blog
  index is rebuilt from the posts already saved. A finished transcript is
  shown even when saving it failed, with a note that it may be gone after a
  restart, and is saved again the next time it is read.
- **SakaDesk says when your preferences cannot be read.** A quiet note now
  says so, and the choices you make meanwhile, such as language and volume,
  are kept if the preferences can be read again before you close SakaDesk.
- **A failed sign-in check at start no longer leaves you signed out.** The
  check is tried again by itself, and a group that was offline when SakaDesk
  started recovers without you doing anything.
- **Adding a group back no longer asks you to sign in when you still are.**
  This is for a group you removed in an earlier version, or signed in to
  with saka-cli since. SakaDesk first checks for a working sign-in and asks
  only when there is none.
- **"Removed" is said only once a group's sign-in is really gone.** When
  Windows cannot confirm that the saved sign-in was deleted, the group stays
  on the list and you can remove it again.
- **You are no longer shown as signed out when the saved sign-in cannot be
  read.** When Windows does not hand over the saved sign-in, SakaDesk waits
  and checks again instead of asking you to sign in at once. If it still
  cannot be read after about a minute, you can sign in again.
- **The message list says when a saved sign-in cannot be read.** Below
  "Last synced", a line now says that the sign-in can't be read right now,
  so a list that has stopped updating is no longer a puzzle.
- **The log no longer fills up while the saved sign-ins cannot be read.**
  The same lines were written many times a minute for as long as it lasted.
  They are now written a few times, and the repeats are counted instead.
- **The sign-in window says when Google Chrome is missing.** Signing in
  needs Google Chrome. Without it, the window now says so instead of showing
  technical text.
- **A sign-in that worked is no longer shown as failed.** Right after a
  sign-in, SakaDesk sent one more request that nothing needed, and when that
  request did not get through, the window said the sign-in had failed. The
  request is gone.
- **Settings opens even when its values cannot be read.** It says so and
  offers to try again, shows the AI provider and key that are really stored,
  and "Reset to defaults" now applies fully or not at all.
- **A streak, a favourite and your nickname no longer change after a
  request that failed.** A streak that could not be read is not shown as 0
  days for the rest of the day, a favourite goes back when the service did
  not save it, and your nickname stays until a new one has really been read.
- **Your API key is removed only when you remove it.** Choosing no AI
  provider keeps the key, and nothing is sent while no provider is chosen.
- **AI problems are explained.** A reached daily limit, a fault at the
  service and a dropped connection each get their own plain line instead of
  a general error.
- **Update problems are shown in your language.** They come with a fitting
  reason, such as being offline or a full disk. The update icon can be used
  with the keyboard, and installing from it first says that SakaDesk will
  close and reopen.
- **Settings no longer says "up to date" when no version was found.** When a
  check comes back without a version, it now says that nothing was found.
- **Opening SakaDesk while it is still closing works.** It waits for the
  previous window to finish and then opens; if that takes too long, a short
  notice says it is not ready yet. While an update is being installed, for
  at most two minutes, opening it does nothing, where it used to start the
  old version in the way of the installation.
- **"Start with Windows" shows what Windows will really do.** The switch
  follows Windows' own setting and says when Windows has turned it off.
- **A blog post that was missing once is no longer hidden for good.** It is
  asked for again before it is hidden, and hidden posts and members are
  looked at again from time to time and come back if the site has them.
  Nothing is deleted from your backup.
- **Older blog posts that were never listed are found.** A slow one-time
  check reads each member's list of posts again, over several days if
  needed, and carries on after a restart. A post found this way shows its
  title and day first; its time and photo follow when it is backed up or
  opened.
- **Blog dialogs explain problems in your language.** The member list and
  member timeline showed raw English error text when they could not load.
- **Withdrawn messages leave search.** They disappear from search at the
  next update and their text is overwritten in the search index, including
  messages that were withdrawn before this version.
- **Search says when its index could not be finished.** The search window
  now says so and offers "Rebuild index"; your read positions are kept.
- **Favourites shows each item's text and loads faster.** It loads small
  pictures first and opens the full picture on click.
- **Up and Down no longer change the volume in the gallery's voice list.**
  With transcription switched off, the players and the voice list also no
  longer offer it.
- **Reports hide more folder paths.** A folder path directly followed by
  Japanese text, and archive folders you used earlier that the app still
  knows, are now removed from a report as well.
- **Diagnostics shows only what was measured.** It no longer shows a green
  OK or "Never synced" that nothing had checked, and its message count is
  real instead of always zero.

## [0.5.1] - 2026-12-23

### Added
- **A small ⓘ beside "Together for N days" says how the days are
  counted.** The number counts only the days you were subscribed, while
  anniversary cards follow the calendar from your first day.

### Changed
- **"Together for N days" now leaves out the days you were not
  subscribed.** A member's memoir counts the days SakaDesk saw your
  subscription running, and otherwise reads the days the way the year
  recap does, so a pause in between no longer adds to the number. When
  SakaDesk did not see those days, the number may stay the same in the
  first days of January until her first message of the new year.
- **A Windows contrast theme shows which controls are held.** With such a
  theme, a button or switch that is waiting on something else is now drawn in
  the theme's grey with a dashed edge, so it no longer looks like one you can
  press.
- **Her words call you 「あなた」 when you set no nickname.** In the year
  recap and its poster, her Japanese lines could show the app language's
  word for "you" in place of your nickname, which read oddly in her
  sentence. They now say 「あなた」 in every language.
- **An incoming call offers "Not now" instead of "Decline".** A call you
  do not take stays in the chat and can be heard there later, so the left
  button says so, both in the chat and on the year recap's call.

### Fixed
- **"Been with you longest" counts the days you were really together.** A
  member you left for a while and came back to could be given this title
  over someone who stayed the whole time. It now goes by the days you were
  subscribed. It is left out when a member who wrote only a few messages
  that year has been with you longer.
- **A past year's recap decides "been with you longest" within that
  year.** It counts the days you were together up to the end of that year,
  not up to today.
- **A past year's recap does not call itself "this year".** The opening and
  the My year poster said "this year" in a few lines, also when you opened
  an earlier year or looked back in January. They say "the year" in
  Chinese, Cantonese and Japanese.
- **A recap notification opens the year it names.** Clicking one while a
  recap was already open changed nothing on screen, and when SakaDesk could
  not read the recap years at first the click ended on the Memories home. It
  now opens that year after one calm wait, and offers Retry if the years
  could not be read.
- **The year recap tries once more by itself before it says it could not
  load.** When the recap could not be read for a moment, for example while
  a sync was updating it, the Memories home offered Retry at once, and the
  My year offer on the home stayed away until you opened the home again.
  Both now wait a few seconds and try again quietly. The home offers Retry
  when that second try fails too.
- **A year recap that opens on its member list starts at the page's
  title.** With the keyboard or a screen reader you began at the top of the
  window; you now begin at the recap's heading, unless you had already moved
  to a control.
- **A recap that is no longer there does not offer Retry.** When a
  member's recap was no longer at its place, the page offered Retry, which
  could only fail again. It now says gently that this recap cannot be
  opened, with Back.
- **Back from a recap that cannot be opened shows the member list afresh.**
  The list came back as it was, with the row that had just led nowhere. It
  is now read again, so a member whose place changed during a sync appears
  where she is now.
- **The year recap no longer looks empty while your archive is out of
  reach.** When the folder that holds your messages could not be reached
  for a moment, the recap could show no years at all. It now says it could
  not load and offers Retry, which finds them once the folder is back.
- **The day's On This Day notification no longer goes missing when your
  archive was out of reach at its time.** If the folder that holds your
  messages could not be reached when the day's notification was due, the
  day was passed over for good. It now waits and arrives later that day,
  once the folder is back, still only once.
- **My year says when your poster could not load.** If your own year poster
  could not be loaded from the Memories home, the member list appeared with
  no word of why. It now says the recap could not load and offers Retry.
- **A picked poster photo is never saved as the wrong one.** When a photo
  you picked for the year poster was kept but could not be shown yet, the
  page kept the earlier photo without a word, and Save wrote that one. It
  now says so softly and holds Save, in the styles that draw that photo,
  until you choose again (a new pick, Another photo or Restore the original
  pick) or the poster is loaded again; the other styles stay free to save.
- **The "your recap is ready" notice could be lost on a new install.** If
  SakaDesk first looked before your messages had been downloaded, the notice
  for that year never appeared. It now appears once the recap can be made.
- **An anniversary card you had earned could lock again after a
  subscription ended.** A member's binder now counts up to the later of her
  last message and the last day SakaDesk saw your subscription running, so
  those cards stay earned after the subscription has come to an end. Until
  SakaDesk has seen the subscription running, it still counts up to her
  last message.
- **Your sign-in no longer shows as expired right after launch.** When
  several groups renewed their sign-in at the same moment, one of them could
  show as expired although it had just been renewed, and the mark stayed
  until you restarted SakaDesk. SakaDesk now checks what it saved, corrects
  it, and looks again on its own while a sign-in is being renewed.
- **The app no longer pauses while Windows reads your saved sign-in.** When
  the system's credential store answers slowly, signing in, signing out,
  syncing and opening chats keep the rest of the app responsive.
- **Notification settings say why they are held.** While Notifications is
  off, the switches under it could not be reached with the keyboard and gave
  no reason. They now stay reachable, and a quiet line on the page says that
  turning on Notifications lets you choose them; the Memories notification
  time also says when it waits for one of its notices to be on.
- **Tooltips and small labels are readable in a Windows contrast theme.**
  The dark tooltips and the little labels over photos let what lay behind
  them show through; they are now drawn solid in the theme's colours, with
  a thin outline.
- **Memories comes up sooner while SakaDesk syncs.** During a sync, the
  Memories home and the member lists of the year recap and of the memoir
  could take several seconds to appear although nothing had changed. The
  lists now appear much sooner; the home is quicker too, though it can
  still be slow until the sync ends.

## [0.5.0] - 2026-12-19

### Added
- **Make everything larger or smaller.** Settings → General → Interface
  size zooms text, pictures and controls from 80 % to 150 %, and Ctrl +
  mouse wheel changes it too. SakaDesk remembers the size you pick.
- **Relive your archive with each member.** The new Memories page opens on a
  board with a moment from this day in past years and leads to On This Day
  with that whole day's messages, a photo album by month, your favorites on a
  cork board, and a memoir for each member. A memoir collects cards for her
  milestones, a month-by-month timeline and the times she called you by name,
  and shows how long you have walked together. Memories' pages lie on warm paper
  touched with your group's colour.
- **Look back on your year with each member.** Memories also has a year
  recap: a short story of her messages, photos and voice from the year,
  and a poster you can save with your choice of photo and sentence, with
  your nickname hidden if you like. It opens on
  December 1 with the year so far and leads the Memories cards through
  January; past years stay on the shelf. With several members it starts
  with all of them together.
- **A poster of your own year.** The year recap draws your year with
  every member as one rising line: the first message of the year,
  anniversaries, your letters and the milestones you reached, in date
  order. In December and January, once your year is ready, My year on the
  Memories home opens it straight away; save it as an image, with or
  without your nickname.
- **Four ways to keep her year.** The year poster comes as a single line
  of hers, a title page, a map of the year or twelve months of photos. Pick
  the one you like, and soften her photos if you wish.
- **The recap is made on your PC.** SakaDesk picks the photos and sentences
  by its own rules and finds faces in photos with two small models that come
  with the app. Nothing from your messages leaves your PC for it.
- **Listen and leave notes in Memories.** A late-night voice radio with
  a sleep timer and a photo calendar that opens any day. Set an old day
  beside this year, see her day pieced together from different years, or
  pick a month's album cover; notes you leave on a day or a card come back
  a year later and stay on this PC.
- **Memories can now remind you.** SakaDesk can send a Windows notification
  for On This Day, members' birthdays, your membership anniversaries and the
  year recap, and, if you turn it on, when a foil card joins a binder.
  Clicking one opens that page in Memories, and nothing is shown while you
  are already in Memories. Each kind has its own switch in Settings, along
  with the time of day they arrive (Japan time).
- **Open-source licences are included.** The installed app carries the
  licence text of every bundled component.

### Changed
- **Long messages are easier to read on a wide screen.** A message no longer
  stretches across the whole chat; its lines wrap at about 45 Japanese
  characters.
- **Chat photos and videos grow with a wide chat.** On a large screen they
  take more of the chat column, up to half again their earlier size; on
  smaller screens they stay as they were.
- **Photos and videos fill the viewer on every screen.** On a large or
  high-resolution screen, opening a photo or video showed it small in the
  middle; it now fills most of the window, enlarged when needed, in chats,
  blogs, Memories, the media gallery and Favorites.
- **The media gallery and the blog photo album open fast, even with
  thousands of photos.** Photos and videos now show as small thumbnails that
  load as you scroll, with a colour preview while each one arrives, instead of
  loading every full-size photo at once. While SakaDesk is still preparing
  thumbnails in the background, both show how far it has got, or that it is
  paused.
- **Videos show a still frame in every gallery.** Video tiles now show a
  frame from the video instead of a blank square, prepared in the
  background and kept small on disk.
- **You can always tell when SakaDesk is still loading.** Chats, galleries,
  Memories, sign-in and settings show a clear loading state instead of a
  blank or frozen screen. Long waits explain what is happening and offer
  Cancel or Retry.
- **Fonts now come with the app.** SakaDesk no longer downloads its fonts from
  Google when it starts, so text looks right straight away even offline,
  behind a proxy or where Google is blocked. The installer is larger as a
  result.
- **Chats reopen and refresh faster.** Coming back to a chat, or finishing a
  sync that brought nothing new, no longer reloads the whole conversation, and
  starring a message no longer redraws the chat.
- **The window stays smooth while syncing.** It no longer redraws everything
  every second during a sync; only the progress itself updates.
- **Messages stays where you left it.** Switching to Blogs or Memories and
  back keeps the open chat, its scroll position and the member list, instead
  of loading them again. A call you declined does not ring again when you come
  back.
- **Chat photos load lighter.** Photos in a chat are shown from smaller copies
  wherever they look the same on your screen, and the viewer still opens the
  full photo. Voice and video messages only look up their text when it can be
  shown, so with transcription off a video no longer shows subtitles from an
  earlier transcript.
- **Blogs open faster.** In a long list the blog cards appear sooner, and a
  blog's pictures after the first one load as you scroll.
  The blog feed's background also uses less graphics power.
- **SakaDesk starts with less to load.** Memories now loads the first time you
  open it, and the conversation list checks for changes less often.
- **More things work without a mouse.** A "Skip to content" link appears when
  you press Tab, the photo viewer has older and newer buttons, groups can be
  moved up or down from their menu, and messages can be starred from the
  keyboard.
- **Tidier text.** Message times and unread counts line up, headings and
  Japanese blog titles break at more natural places, and Settings no longer
  shifts sideways when you switch tabs.

### Fixed
- **Syncing no longer re-downloads a whole chat each time.** A chat that
  lists a member who has not posted there was read again from its very first
  message on every sync, which was slow and could make the service ask
  SakaDesk to wait. SakaDesk now only looks for new messages in such a chat.
- **SakaDesk reopens at the size and place you left it.** With Windows display
  scaling above 100 %, the window always opened at the same large size, or
  grew each time. It now comes back at the size and position you closed it
  at, maximized if it was. If the screen it was on has been unplugged, it
  opens on a screen that is still connected.
- **Bug reports hide your nickname for every group.** Previously the
  nickname you use in each group's app could appear in a bug report's logs;
  it is now replaced, along with your Windows user name (also its shortened
  form, as in temporary-file paths) and archive folder.
- **No more red corner on the incoming-call window.** The rounded corners of
  the bottom-right call card are see-through again instead of showing a solid
  red patch, on every display scale.
- **Blogs stopped updating for a whole group** when an official post had an
  unreadable or future date. A post with an unreadable date now waits until it
  has one, a future date no longer holds back new posts, and an archive that
  already stopped recovers on the next sync.
- **Search indexing could stall for minutes** on a blog post with unusual
  markup; it now finishes quickly.
- **An archive saved at the top of a drive showed no messages**; it loads
  again.
- **Searching for quotation marks or percent signs found unrelated messages**;
  such characters are now searched exactly as typed.
- **Member photos in the blog member picker stayed missing** after a failed
  download; they are downloaded again the next time the picker opens.
- **Opening a very long blog post no longer makes the rest of the app wait**
  while the post is prepared for reading.
- **Verify & fix media no longer says all media is present** when it skipped
  files whose saved location is outside a group's folder; it now says how many
  it skipped.
- **Unread messages could not be revealed with the keyboard.** The unread cover
  is now a button you can reach with Tab and open with Enter or Space, and
  "Reveal all unread" is in the chat's ⋯ menu.
- **The search box no longer traps Tab and Enter.** You can now reach the
  filters and "Load more" with the keyboard, and the arrow keys no longer move
  the selection while you pick a Japanese or Chinese candidate.
- **Screen readers can now use the media players.** Play, mute, full screen and
  the position and volume sliders are named, the controls stay visible while
  you use them from the keyboard, and photos in a chat open with Enter.
- **Screen readers stay inside an open dialog.** The app behind a dialog is no
  longer read out or clickable while it is open, and menus now open on their
  first item with a visible focus ring. A settings error now waits until the
  dialog closes instead of appearing over it.
- **Screen readers now hear short messages.** "Copied" and incoming calls are
  announced, even while a photo viewer or another dialog is open.
- **Setup shows a failed save next to the folder field.** If saving the archive
  folder fails for any reason, the setup screen now says so under the folder
  field instead of in a separate message.
- **Voice transcripts are easier to read** and each line can be chosen with the
  keyboard to jump to that moment.
- **Long laughs and dashes no longer get cut off.** A message, memory or letter
  with a long unbroken run such as "wwwww" or "〜〜〜" now wraps inside its
  bubble instead of running past the edge.
- **Windows High Contrast now shows what is on and what is selected.**
  Switches, the selected group, conversation, tab or filter, the current sync
  step and the edges of dialogs and cards stay visible with every contrast
  theme.
- **High Contrast shows borderless buttons.** Buttons without a border of
  their own now get an outline, so they stay visible with every contrast
  theme.
- **Translations look like the language they are in.** Chinese and Cantonese
  translations now use Chinese characters' own shapes instead of Japanese ones,
  are no longer slanted, and their controls are easier to read.
- **The error screen is now in your language** and matches the rest of the app.
- **Update checks no longer stop when a release has no notes.** SakaDesk keeps
  offering new versions even if one was published without a description.
- **Clicking a notification while SakaDesk is closing no longer leaves later
  clicks stuck.** A click now gives up after a few seconds instead of waiting
  for a window that is going away.

### Security
- **Other programs and web pages can no longer use SakaDesk's local
  connection.** SakaDesk now answers only its own windows. Other apps, other
  Windows accounts on the same PC and web pages open in your browser can no
  longer read your archive, change settings or remove your sign-in through it,
  and their refused attempts no longer crowd out the log that bug reports
  include.
- **Installers no longer include leftover development sample data.** A sample
  file that earlier versions bundled by mistake has been removed.
- **Blog posts and saved files can no longer take over SakaDesk.** A file
  saved from a blog post now only ever opens as a picture, video, voice clip
  or plain download, and blog images fetched for saving or copying must be
  real images from the official sites over a secure connection.
- **Links in blog posts and messages open in your browser.** A link can no
  longer replace SakaDesk's window with another site, and links to anything
  other than a web page are ignored. Search highlighting in a blog post can
  no longer turn the post's text into part of the page.
- **SakaDesk only runs the code it ships with.** The app now tells its window
  to refuse scripts, styles and fonts from anywhere else, as a second line of
  defence if hostile content ever slips through.
- **Data from the official sites can no longer place files outside your
  archive.** Member and post codes from the blog sites and ids from the
  message service are now checked before SakaDesk uses them in folder or file
  names, and anything that would lead outside your SakaDesk folder is
  skipped. Member photos are saved and shown only as pictures.
- **Only you can change where SakaDesk keeps your archive.** The output folder
  can now only be chosen with Browse, in Windows' own folder picker, and
  SakaDesk only opens files inside the group folders it creates there, so a
  web page or hostile content can no longer point it at your other files.
  Network locations, whole drives, system folders and your user folder itself
  are refused (a mapped drive letter works), and the folder you already use
  keeps working.
- **SakaDesk no longer runs text as code anywhere.** Clicks on notifications
  and the call window used to need that; they now work without it. Content
  that slipped past the other defences can no longer turn text into a running
  script.
- **Bug reports and the diagnostics panel hide your Windows user folder**,
  including the escaped paths that appear in error messages, and hide
  translation API keys.
- **Blog backups download pictures only from the official sites** over a
  secure connection and refuse oversized files, so a tampered blog post cannot
  make SakaDesk contact other machines on your network.
- **Your translation key is only sent to the service it was saved for**, and a
  speech-to-text clean-up step can no longer send it anywhere else.
- **Downloads keep a safe file name**, and copying to the clipboard works only
  for photos, videos and voice messages.
- **The installer no longer contains developer test files or a debugging build
  of the launcher**, and the app's security protections also apply to its
  internal error pages.
- **Updates are checked against SakaDesk's own signature.** The built-in
  updater now installs a new version only if it was signed with the SakaDesk
  release key, is exactly the version it offered, and is still unchanged at the
  moment it starts. Anything else is refused, and Settings says the update
  could not be verified.
- **Uninstalling uses Windows' own credential tool** from the system folder,
  never a program with the same name somewhere else.
- **Synced photos, videos and voice only come from proper web addresses.**
  SakaDesk now downloads message media only over a secure connection from
  internet hosts, never from your own network or PC, and a message with a
  malformed id is skipped instead of being saved under a wrong name.

## [0.4.2] - 2026-11-10

### Added
- **Update from Settings.** Settings → Updates now has buttons to download
  the new version, follow its progress or cancel it, and install it, instead
  of only saying a new version is available. A version you skipped on the
  update icon can still be installed there.

### Fixed
- **Sync progress now matches what is really happening.** Groups now sync one at
  a time (乃木坂46, 櫻坂46, 日向坂46, then Yodel when several start together), so
  the sync window no longer shows one group while another downloads in the
  background. A group waiting its turn says so, the download bar always reaches
  the end (failed files are counted apart), and the remaining time only appears
  once it can be estimated honestly.
- **No more needless re-logins after the PC wakes up.** An expired sign-in is
  now renewed automatically in the background, so syncing continues without
  asking you to log in again.
- **A clear alert when you really need to log in again.** If a group's sign-in
  can no longer be renewed, SakaDesk shows one Windows notification (click it
  to log in) and a warning dot on the tray icon until you do. If you were only
  offline, the warning clears by itself once SakaDesk can reach the service
  again.
- **Read progress is no longer lost after a slow start.** If SakaDesk could not
  load your read progress at startup, it keeps trying and saves what you read
  in the meantime.
- **The bottom-right call window is just the call card.** The dark frame
  around it is gone.

## [0.4.1] - 2026-11-09

### Added
- **Sent letters show how many there are.** The sent-letters overview now
  shows the number of letters at the bottom, like Favorites.

### Fixed
- **In-app upgrades no longer fail with "file in use".** Clicking the update
  ring during a download started a second download, so the installer could
  not open; a click now does nothing while downloading (the small × cancels),
  and a cancel really stops the download. From 0.3.4 or 0.4.0, let the
  download finish without clicking, then click the ring when it turns green.
- **Your nickname appears in Windows notifications and Favorites.** The
  "%%%" placeholders in members' messages showed as is there; they now show
  your nickname, as in the chat.

## [0.4.0] - 2026-11-09

### Added
- **Sent letters open in a viewer.** It shows the letter image, the full text
  and a date link that jumps back to it in the chat. Click the image for the
  large view with zoom; the arrows always go in time order, and narrow windows
  give the letter more room.
- **Zoom photos with the mouse wheel.** In the photo viewer and the media
  gallery, scroll to zoom in where you point, or use the zoom buttons or a
  double-click; drag to move around a zoomed photo.
- **A Japanese-style calendar.** The date calendar marks Japanese public
  holidays (point at a day to see its name), shows Sundays and holidays in red
  and Saturdays in blue, and lets you click the month title to pick any year
  and month.
- **Small celebrations.** Your first complete sync ends with a short
  celebration, and a chat shows a card when a member passes 1,000, 5,000 or
  10,000 messages, or when your subscription reaches day 100 and each full
  year. Nothing needs to be closed, and reduced motion keeps them still.
- **Incoming calls while SakaDesk is in the background.** When a member sends
  a voice message while the app is hidden, minimised or behind other windows,
  a small call window rings at the bottom right of the screen; answer to play
  it there, or miss it and get a missed-call notification instead. It stays
  out of the way during fullscreen apps, presentations and Focus Assist, and
  you can turn it off in Settings.
- **SakaDesk keeps running in the system tray.** Closing the window now hides
  it to the tray and keeps syncing in the background, so notifications still
  arrive; use the tray icon to open the app, sync now, or quit. You can also
  start SakaDesk with Windows. Both are in Settings.
- **See a member's list icon, chat icon and call-screen photo.** Open them from
  the new buttons on the profile card, by clicking the large avatar, or with
  View images on a member's right-click menu. Copy and save work like other
  photos.
- **Avatar history.** Every time a member changes one of these images,
  SakaDesk keeps the old one; flip through them with the arrow keys and see
  when each was in use.
- **Messages from just before you subscribed.** After updating, the next sync
  adds the day or so of messages the member sent right before your first
  subscription, which the app never downloaded before. These recovered
  messages also show up in search.
- **Your sent letters are now kept in your archive**, even after a
  subscription ends, and they appear in the chat where you sent them, with
  the avatar you had at the time. Sent Letters in the chat menu shows them
  all; click one to open it in the letter viewer.
- **Dates stay at the top of the chat while you scroll.** Each day starts
  with a date label (Today, Yesterday, or the date); click it to open the
  calendar and jump to another day.
- **Your own nickname and avatar for each group are now archived.** Only those
  two are kept; other profile details are not stored.
- **Incoming calls for new voice messages.** Opening a member's chat whose
  newest voice message you haven't heard rings like a phone call; answer to
  play it, or decline and it rings again the next time you open the chat.
  You can turn this off in Settings.
- **Windows notifications for new messages.** Each chat with new messages
  gets one notification with their photo and a preview; click it
  to open the chat at that message. You can hide message content or turn
  notifications off in Settings.

### Changed
- **Grey text is darker** and easier to read, also on grey backgrounds such as
  the search footer and the background preview. Hinatazaka's unread covers now
  use the official app colours.
- **Arrows go older and newer.** In the photo, video and voice viewers and
  galleries, left goes to the older item and right to the newer one, whichever
  way the list is sorted. Images inside a blog post keep their reading order.
- **One tidy translate icon.** Every message has the same small, neutral
  translate icon at its bottom-right corner, next to the time. The Show text
  button under a voice message is neutral too.
- **Slim scrollbars.** Scrollbars are thin and rounded, and grow a little when
  you point at them.
- **The title bar matches the app on Windows 11** instead of the standard
  window colour.
- **Calmer colours.** The group colour now marks only where you are, what is
  selected and the main action. Secondary buttons, counts and tool panels are
  neutral.
- **The side feature list shows icons only.** Hover an icon to see its name.
- **Empty screens are friendlier.** An empty list now shows a soft circle, a
  short title and a hint instead of grey text.
- **Japanese text always uses Japanese letter shapes.** Member names,
  messages and blog titles are shown with Japanese letter shapes whatever
  language the app is in.
- **Favourites (推) hearts are pink in every group.** The heart on a member
  and the Favorite filter keep the same pink whichever group you are in.
- **Starred messages use one yellow star in every group** instead of the
  group colour.
- **Yodel now uses its own periwinkle colours.** The old green came from one
  member's page; Yodel screens now follow the Yodel logo colour.
- **A cleaner main window.** The add, search and settings buttons on the left
  now use SakaDesk's own soft colour, the feature list shares the group's
  background with the member list, and chats and blogs sit on one rounded
  page. The member list widens on large windows to
  show four or five members per row.
- **Chats are easier to read.** Messages sent in a row show the name, photo
  and time only once (hover a message to see its time), and the chat title
  shows the member's photo and how many days you have been subscribed.
- **One consistent colour design per group.** Badges, buttons, member
  names, links, dialogs and the voice player now follow each group's logo
  colours, so every group looks equally clear. The official title bars,
  sidebars and unread covers keep their official look.
- **Hovering a group in the left rail shows its Japanese name** (乃木坂46,
  櫻坂46, 日向坂46) instead of an internal id.
- **The sidebar no longer re-reads your whole archive every two seconds**, and
  it pauses while the window is minimized. Avatars load from your local
  archive, so they also show offline.
- **Logs no longer contain letter contents or signed image links**, so a
  diagnostics report is safer to share.
- **The sync screen says when it is scanning a chat's full history for the first
  time**, and the member count no longer runs past its total.
- **When the server is busy, a chat is retried on the next sync** instead of
  looking empty or missing messages until then.
- **Blogs match the new look.** The latest-posts grid, the reader and the
  timeline beside it now use the same design as the chats, keeping each
  group's soft background colours and each member's colours in the reader.
  Posts read at a comfortable width with more space between lines, dates
  follow your app language, and the older and newer posts float at the bottom.
- **Dialogs, menus and the photo viewer match the new look.** Settings, search,
  the date picker, favourites, the media and photo galleries, the member lists
  for blogs, About and every other window now share one calm design and one
  menu style; photos and videos still open in a dark full-screen viewer.
  App windows such as Settings, search and About use SakaDesk's own colours
  whichever group is open, while a chat's calendar, favourites, media and
  background windows use that group's colours. The sync repair rows in
  Settings say which group they act on.
- **Confirmations appear inside the app.** Resetting settings, deleting the
  blog backup, a deep re-sync and revealing all unread messages now ask in a
  SakaDesk window instead of a browser pop-up, with Cancel selected first.
- **The first-launch screens match the new look.** The terms, the group
  picker, sign-in, the data folder setup and the sync progress now share the
  app's calm design on SakaDesk's soft aurora, and each group's card, terms
  link and sign-in show that group's own colours.
  In a small window the terms now scroll instead of cutting off the Accept
  button, and the settings error message appears in your language and can be
  closed.
### Fixed
- **Videos no longer get stuck loading or freeze mid-play.** Opening many
  videos or voice messages no longer blocks the next ones from loading. Players
  now show a spinner while they wait for data, and a message with Retry if
  playback fails. Videos, voice messages and sync progress also keep loading
  during long sessions, instead of stalling for several minutes after the app
  has been open a while.
- **Voice and video durations always show** instead of sometimes reading
  0:00 / 0:00.
- **Opening Settings no longer slows the app down.** With a large blog
  archive, the blog cache size and backup counts took up to 20 seconds to
  appear and held up everything else meanwhile. The counts now appear in a
  few seconds and the rest of the app stays responsive.
- **Gallery photos no longer slide above the tabs** when you scroll.
- **Member photos are sharper** in chats, member lists and the blog member
  picker, and the selected member's ring stays clean.
- **The avatar no longer shows a dark outline** after you close a profile.
- **Favourites and member lists show placeholders while loading.** Video
  favourites show a clear loading shimmer, and video and voice favourites load
  as you scroll to them, so Favourites opens quickly.
- **Diagnostics opens immediately.** Disk usage fills in once it has been
  calculated, instead of the whole panel waiting for it on a large archive.
- **Voice messages fit their bubble neatly.** The player follows the bubble's
  corner, and the transcript joins the message without a step at the corners.
- **Tabs and blog filters start at the top.** Switching media gallery tabs or
  the blog feed's All / Favorite filter shows the new list from its start.
- **Links in messages are easier to read.** They are darker and underline when
  you point at them.
- **The chat menu button stays visible on hover** on coloured chat headers.
- **Cancel ends the whole first sync.** Pressing Cancel while SakaDesk
  downloads your groups for the first time used to leave the first sync
  hanging on the group it was running, so the other groups never started and
  your blog backup choice was never saved. It now stops the sync, closes the
  dialog, and still saves your blog backup choice.
- **Yodel's location warning uses Yodel's colours** instead of those of the
  screen behind it.
- **The member count in the search filter is translated** into your app
  language.
- **Jumping to an old date is quick.** Picking a day in the chat calendar now
  goes straight there instead of scrolling through every message in between,
  then glides the last stretch into place and gently highlights the message you
  land on. Jumps from search results, notifications and the media gallery glide
  in and highlight the message the same way.
- **The new-message count after a sync is now exact.** It used to include
  messages that were already saved.
- **A chat could stay frozen if its whole history was an exact multiple of 200
  messages** and the member had posted nothing new. Sync now handles this case
  and the chat updates again.
- **Favoriting a message during a sync could lose the messages that sync had
  just downloaded.** Both now take turns writing the file.
- **One failed refresh no longer hides every unread badge** in the sidebar.
- **An unread badge could never clear after a member withdrew a message**, and
  withdrawn messages still counted in chat totals and showed up in search.
  Badges and totals now leave them out, as the chat does, and search no longer
  adds them; the one-time full re-read of each chat after updating also removes
  the ones search already had.
- **Installing an update from inside the app could just close SakaDesk and do
  nothing**: the installer often gave up because SakaDesk hadn't finished
  closing yet, so nothing was installed and the app didn't reopen. It now waits
  for SakaDesk to close, installs the update, and reopens it.
- **After an update, the diagnostics report could list an outdated component
  version**, which made bug reports misleading. Leftover version information
  from the previous install is now removed when updating.
- **Some chats were missing many messages from members who were not in the room's
  current lineup** — for example the official 日向坂46 room's 2021–2022 member posts,
  earlier lineups of a single's live-event room, and announcements posted as the
  room itself. After updating, the first sync re-reads each chat once and adds
  them with their photos and videos. It goes slowly so the server doesn't refuse
  it, so it can take a while; if the server still asks it to slow down, the
  remaining chats are read on the next sync.
- **Retry on the blog screens works.** After a failed load, Retry now reloads
  the latest posts, or the post you were reading, instead of leaving an empty
  page or sending you back to the list.
- **The arrow keys no longer switch blog posts by accident.** Left and right
  now leave the post alone while you type in a text field, use a blog dialog
  or the photo viewer.
- **Closing one window no longer closes the one behind it.** Escape now
  closes only the top window (for example the date picker over the media
  gallery), and every window keeps the keyboard inside it and puts you back
  where you were when it closes.
- **Settings that fail to save now say so.** If a setting cannot be saved, a
  message appears under it and an error notice shows above the Settings
  window, instead of the change seeming to work.
- **Adding a group could start its first sync twice.** It now starts once.
- **Settings could reset after closing the window.** If the settings file
  could not be read at that moment, for example while antivirus was scanning
  it, saving the window size replaced it and the next launch started setup
  again. The file is now left untouched.
- **Read progress could be lost after a slow start.** If saved chat state
  failed to load when SakaDesk started, reading a message could overwrite
  earlier progress. SakaDesk now retries the load and does not save read
  progress until it has loaded.
## [0.3.4] - 2026-11-03

### Changed
- **Blog translations can now be shown or hidden**, like message translations:
  they appear automatically when translation finishes, click the "✓ translated"
  badge to hide or show them again, and they tuck away on their own once you
  scroll past the post or open another blog.

### Fixed
- **A brief server hiccup on one group could stop the entire sync**: if the
  member list for a single group failed to load, no group synced that round.
  That group is now skipped for the round and every other group syncs normally.
- **Some chats silently stopped receiving new messages after 0.3.2** — often
  official group channels and members whose chat history starts at your
  subscription date: every sync of that chat failed in the background, so it
  stayed frozen while your phone kept getting new messages. These chats update
  again, and messages you missed are filled in automatically on the next sync.
- **The member profile's subscription streak read awkwardly** (e.g.
  "購読して 128 日間！"): the line was assembled from separate fragments. Each
  language now has one natural sentence, such as 「メンバーシップ継続 128 日！」,
  「已連續訂閱 128 天！」 and "Subscribed for 128 days in a row!".
- **Members whose subscription you didn't renew stayed under "online"
  forever**: since 0.3.2, sync stopped checking lapsed subscriptions at all, so
  their last-known online status never changed. Sync now checks them again, and
  lapsed members move to the offline section on the next sync.
- **Copying a blog image to the clipboard showed "Failed to copy"** when
  the post's images were not backed up locally (blog full backup off, the
  default): the official image server blocks direct in-app downloads. Copy now
  fetches the image through the app, the same way Save already did.
- **Uninstalling offered to delete your saved credentials and settings with
  Yes preselected**, even during a silent (scripted) uninstall, where a stray
  Enter would wipe them. Silent uninstalls now never delete your data, and the
  question during a normal uninstall defaults to No.

## [0.3.3] - 2026-07-09

### Fixed
- **A first sync only kept each member's most recent 1000 messages**, silently
  leaving out older history even though it had already been downloaded. A fresh
  sync now saves a member's complete message history. Members you synced before
  this fix stay capped until you run a full re-sync (Force Resync), which now
  back-fills their older messages and media.
- **Blogs would not load at all**: the first blog sync crashed for every group,
  so no blog posts appeared. Blog syncing now completes and posts load normally.
- **A chat could show a wrong unread badge borrowed from another group**: when
  two groups in different services happened to share an internal id, one group's
  unread count could appear on the other. Unread badges are now tracked per
  conversation, so each shows its own count and clears to match your phone.

## [0.3.2] - 2026-07-08

### Fixed
- **Terminal/console windows popping up on their own, sometimes several times**:
  the app's silent login-refresh tried to drive a bundled headless browser that
  the installer does not ship, which kicked off a runtime Chromium download in a
  visible console window (and retried on network hiccups). The refresh now reuses
  your already-installed Chrome/Edge — the same browser used to log in — so
  nothing is downloaded, and the packaged app now keeps any child process
  windowless as a safety net.
- **Your selected groups, favorites, layout and open chats could reset to
  defaults on launch**: a start-up timing issue occasionally saved a blank
  default state over your real one. Your saved settings are now loaded before
  anything can overwrite them, and the app reliably reopens on your last group.
- **A settings change made right before closing the app could be lost**: pending
  changes (a toggle you just flipped, the conversation you last read, scroll
  position) are now flushed when the window closes instead of being dropped.
- **Favoriting a message could silently undo itself**: when the server rejected a
  favorite the star stayed lit until the next reload; a failed favorite now
  reverts immediately and tells you it didn't save. Favorites also update the
  correct message when two groups share a message number.
- **Date search and the calendar could jump to or highlight the wrong day** for
  messages around midnight, because dates were bucketed in UTC while messages
  display in your local time. Both now use local dates consistently.
- **Sync could not be stopped once it was verifying files, and the sync window
  could get stuck spinning** on an error. Cancelling now stops the verify pass
  too, the window is always dismissable, and sync errors show a readable message.
- **Search could silently drop results or show wrong totals** when two groups
  happened to share a message number; results are now counted per group.
- **The app could freeze while browsing a large library**: heavy disk, database
  and credential reads now run off the main request path, so the UI and media
  playback stay responsive.
- **Launching a second copy (or reopening quickly after closing) showed a
  "Server failed to start" error**: a real single-instance check now focuses the
  running window instead, and the start-up wait was lengthened to cover a normal
  close-then-reopen. A minimized-then-closed window no longer restores off-screen.
- **An interrupted in-place update could roll back after locking program files**:
  the updater now shuts the app's background worker down before exiting, and the
  uninstaller only removes the app's own files instead of the whole chosen folder.

- **Translation "API key not set" even when it looked configured**: the AI
  settings panel could show the key as "saved securely" while it was actually
  missing from the OS credential store, so translation failed with a confusing
  message. The panel now warns clearly when a provider is set but no key is
  stored, and the status self-heals after a failed translation.
- **Window grew on every restart** at non-100% display scaling; window geometry
  is now correct at any DPI scale and across multiple monitors.
- **Manual "Check for updates"** now forces a live check instead of possibly
  reporting a stale "up to date".
- **In-place updates** now close a running app cleanly (WM_CLOSE) instead of
  risking a rolled-back install.
- **Blog metadata sync** no longer fails with an "access denied" error when
  another process briefly holds the blog index (antivirus/search indexer); the
  write is retried.

### Security
- **The built-in bug report could put which group/member you message into the
  public issue it opens.** Bug reports and copied diagnostics are now scrubbed —
  the specific member and any custom data-folder path are removed before anything
  leaves the app.
- Hardened the local API against path traversal, DNS-rebinding, and
  cross-origin/CSRF (SEC-1, SEC-2, API-I2).
- Self-update downloads are restricted to HTTPS GitHub hosts (SEC-4).
- Secrets are scrubbed from diagnostics and issue-report output (SEC-5).
- Blog image proxy no longer follows redirects and is size-capped (API-I3).
- Credential store no longer silently falls back to a plaintext keyring
  (opt-in only; SEC-3).
- Fixed a sync-cancellation data-corruption risk (SVC-C1) plus assorted
  sync/blog/search correctness fixes.

## [0.3.1] - 2026-07-04

### Added
- **Verify & Fix media** (Settings → Sync): scans downloaded messages and
  re-downloads any missing images/videos, per service.
- **Deep re-verify** (Settings → Sync): an on-demand full re-sync that re-checks
  every member's entire timeline from scratch and re-downloads anything missing
  (files already saved are skipped). Catches gaps the media-only check cannot —
  including entirely-missing messages. Behind a confirm, as it is slower and makes
  many API requests.
- A clear warning when logging into **Yodel** from outside Japan — Yodel's web
  service is Japan-only, so a login from another region can't reach its servers.
  The app now detects this before login and explains how to proceed (connect from
  Japan and try again) instead of failing silently.

### Fixed
- Interrupted syncs no longer permanently skip message media — the sync cursor is
  held behind any message whose media has not been confirmed on disk.
- API key and login are no longer dropped on app update or reinstall. Credentials
  are now isolated per entry in the OS keyring (via pysaka 0.4.2), so a routine
  session refresh can no longer overwrite a stored translation/AI API key.
- Translation no longer fails with `no_model` when the saved config omits a model;
  it falls back to the default and self-heals the stored value.
- The log directory now honors `SAKADESK_DATA_DIR`.
- **Verify & Fix media no longer overstates completeness.** Media messages whose
  media has no downloadable source (e.g. expired-media stubs) are now reported as
  unresolved instead of being silently counted as present, and the "all present"
  message is scoped to downloaded messages — so the check never claims complete
  while media is unaccounted for.
- Uninstall now removes the correct saved credentials and auth data (it targeted
  stale `pyzaka`/`zakadesk` names before, missing the current `pysaka` entries).
- **Blog backup now resumes safely after an interruption.** Blog content and
  images are written atomically, and a blog left partial by a crash/interruption
  is detected and re-downloaded instead of being skipped as "done".
- The sync progress window no longer looks stuck after finishing: the
  "downloading media… do not close" warning now clears on completion, and a Done
  button lets you dismiss it (it also auto-closes).
- Settings → AI now opens without waiting on the OS keyring. The key-status read
  behind `/api/translation/config` is cached in memory (warmed at startup,
  invalidated on save/clear) instead of being re-read on every open; a brief
  loading indicator covers the first open after launch.

### Changed
- Starting **Verify & Fix media** now closes the settings panel so the validation
  progress and result are in focus.
- The **Deep re-verify** confirmation now uses an in-app styled dialog matching the
  rest of the UI, instead of the browser-native `window.confirm` popup.
- After **Verify & Fix media**, the progress window stays open and shows the
  results — any media with no available source is listed by **member and date**
  (with a Done button to dismiss) instead of the panel auto-closing.
- **Withdrawn (member-canceled) posts** are now hidden from the message list and
  no longer counted as missing media. Their status is recorded in the synced data
  on disk but not shown. Existing messages pick this up after a re-sync (which
  backfills the message `state`); Deep re-verify does a full backfill.
- **Translation** is no longer marked "Experimental".
- The translation **target language** in Settings → AI now appears immediately
  (from the saved value) instead of waiting for the config to load.
- **Blog backup** wording and progress are clearer: it's called "backup" (not
  "cache"), the size shows a "Calculating backup size…" indicator, and an active
  backup shows "Backing up blogs… X of Y".

## [0.3.0] - 2026-07-01

### Added
- **AI transcription** — on-demand Gemini transcription of voice/video messages
  with timeline-synced segments and click-to-seek subtitles; structured-output
  timestamps, File API for large audio, and safety-block handling.
- **AI translation** — immersive blog translation with in-place DOM injection,
  per-message translation, a unified translate button with error state, and
  provider/model settings.
- **Mobile auth mode** — per-service auth mode (web/mobile) with a redesigned
  account tab, manual refresh_token entry, an Android request profile, and a
  login-time mode choice; rows scoped to connected services.
- **Two-way unread sync (opt-in)** — opening a room in SakaDesk can clear its
  unread on the official app (Windows → phone), and the unread badge reflects
  reads made on the phone (phone → Windows).
- **Blog photo gallery ("Album")** — photo gallery modal with post dates, wired
  into the member timeline, with jump-to-message from a photo.
- **Clipboard copy** — Ctrl+C to copy media to the clipboard in the media viewer.
- **Media gallery** — jump-to-message from photo/video/voice detail via clickable
  timestamps, per-row transcript previews, source labels with a jump action.
- **Settings redesign** — left-sidebar tabs, a shared "AI Provider" block for
  transcription + translation, "Reset to defaults", and "Clear API key".
- Rerun buttons for transcription and translation; diagnostics bundle filename;
  release CI infrastructure.

### Changed
- Unified the Voice, Video, and Photo players into shared components that own
  their transcription across bubble, gallery, and fullscreen contexts.
- Gemini model list centralized and updated to GA IDs (gemini-3.1); stale model
  names auto-reset to default on config load.
- Message/media panels auto-expand and auto-collapse based on visibility.
- Desktop window geometry migrated into settings.json; no longer shrinks on restart.
- Requires **pysaka >= 0.4.0** (mobile auth mode, two-way unread sync, data-loss fixes).

### Fixed
- Numerous transcription/subtitle-sync, auto-expand/collapse, and fullscreen
  control fixes across the media players.
- Auth: reconnection cooldown stops the login dialog re-triggering; disconnect
  state preserved across auth refresh; rotated refresh_token persisted.
- Translation no longer caches truncated (`MAX_TOKENS`/`RECITATION`) output as a
  success; fullscreen photo viewer recovers after a broken image; transcript
  auto-scroll no longer skips every other active segment.
- Many i18n corrections across the 5 locales.

### Removed
- Local Whisper transcription model (transcription is now Gemini-only).

## [0.2.4] - 2026-03-29

### Added
- **Upgrade system redesign** — replaced fragile batch script with direct Inno Setup `/SILENT` invocation; two-stage upgrade icon in service rail replaces top gradient banner
- SHA-256 verification for downloaded installers (mandatory, refuses unverified files)
- Download integrity checks: file size validation + 500 MB download cap
- `auto_download_updates` setting with toggle in Settings (default: OFF, opt-in)
- "Check for Updates" button in Settings for manual version checks
- Auto-relaunch after silent install via Inno Setup `[Run]` section
- Graceful app shutdown before installer launch
- Shorter 5-minute cache TTL for failed GitHub release checks (vs 1 hour for success)
- Download button click tracking via Vercel Analytics custom events on website
- i18n keys for upgrade UI in all 5 locales (EN, JA, ZH-CN, ZH-TW, YUE)

### Changed
- Upgrade icon uses ArrowUpCircle (ready) and Loader2 (launching) icons
- Voice player no longer auto-repeats by default
- Video player: loop, speed, and download controls moved into three-dot menu
- Website screenshots replaced with high-res WebP format

### Security
- Installer filename sanitized to prevent path traversal via crafted API response
- `release_url` validated against `github.com` origin before opening
- Auto-download defaults to OFF — requires explicit user opt-in for silent downloads

### Removed
- `UpdateBanner.tsx` — replaced by `UpgradeIcon` in service rail
- Batch script upgrade mechanism (`generate_upgrade_script`, `launch_upgrade`)
- `/upgrade/launch` API endpoint — replaced by `/upgrade/install`

## [0.2.3] - 2026-03-22

### Added
- Landing page website with i18n support (EN, JA, ZH-TW, ZH-CN) and screenshot carousel — Astro static site with Tailwind CSS for Vercel deployment
- GPL-3.0 license

## [0.2.2] - 2026-03-22

### Fixed
- **Critical:** Sync cascade causing 164 syncs per session instead of 4 — React effect dependency chain created feedback loop where sync completion triggered immediate re-sync
- **Critical:** Blog backup timeout storm — all blog downloads fired concurrently, overwhelming the connection pool and causing mass TimeoutError
- Settings file contention on Windows — `os.replace()` fails when antivirus locks the file; added retry with backoff
- User nickname (%%%) placeholder visible on app load — nicknames now cached during sync and returned in settings API response
- Adaptive sync always hitting 5-minute floor due to `sync_interval_minutes` default of 1

### Changed
- Adaptive sync base interval hardcoded to 10 minutes, decoupled from user setting (which only applies to fixed-interval mode)
- Time-of-day multipliers rebuilt from 13,132 actual Hinatazaka46 messages — peak hours (20:00 JST) now sync every ~5 min, dead hours (01:00-06:00) every ~30 min
- Blog download concurrency limited to 5 concurrent blogs (was unbounded), image semaphore reduced from 50 to 20
- Memoized `connectedServices` in AuthContext to prevent unnecessary effect re-runs
- Nickname refresh runs once per app session (first sync), subsequent syncs use cache
- Removed unused activity multiplier from adaptive sync (was dead code)

## [0.2.1] - 2026-03-21

### Changed
- **Breaking:** Rebranded from HakoDesk to SakaDesk across the entire codebase
- Renamed SDK dependency from pyhako to pysaka (requires pysaka >= 0.3.0)
- Externalized remaining hardcoded Japanese strings to i18n locale files
- Replaced ToS acknowledgement list with official service excerpts
- Moved BlogBackupManager to dedicated background thread
- Centralized settings defaults in settings_store

### Added
- Pre-commit hooks (ruff, mypy, tsc, eslint) for development quality gates
- Comprehensive backend test suites (23 new modules, 80%+ coverage)
- Frontend test suites for SyncModal, useSettings, syncFormatters, downloads
- Atomic file writes for blog index and sync metadata (prevents corruption)
- Batch operations: check_new_messages, group timeline fetch, blog metadata
- ProcessPoolExecutor for GIL-free search index builds
- Timestamp-based sync cursor (replaces message-ID cursor)
- Log rotation with separate error.log
- Video player loop toggle button (replaces auto-loop)
- Blog recent posts cache with Zustand persistence

### Fixed
- Concurrent image downloads bounded to prevent timeout
- React effect dependency stability with useRef in BlogsFeature and useSettings
- Conditional React hook calls in PhotoDetailModal
- TypeScript compilation errors in BlogsFeature
- mypy type errors in search_service, sync_service, and diagnostics
- Flaky BlogBackupManager tests replaced time.sleep with threading.Event
- Frontend snapshot tests compatible with pre-commit whitespace hooks
- Prevent concurrent browser login launches
- freeze_support() added to prevent duplicate app on Windows
- Search indexing moved to background to unblock sync Phase 3

### Security
- CI hardened with explicit permissions per job
- Version validation in Inno Setup to prevent command injection
- Coverage threshold enforced at 80% for backend

## [0.2.0] - 2026-03-16

### Added
- Multi-service architecture — sync and view multiple services simultaneously
- First-launch onboarding flow with login carousel and sequential sync
- Per-service inline sync progress view (replaces empty-state confusion)
- Global fuzzy search across messages and blogs with keyword highlighting
- Blog feature with full-text search, member filtering, and media gallery
- Blog full backup with parallel downloading and background processing
- Internationalization (i18n) with 5 languages: English, Japanese, Traditional Chinese, Simplified Chinese, Cantonese
- Service-themed UI with per-group color schemes and ambient backgrounds
- Yodel service support
- Member favorites and custom service/feature ordering via drag-and-drop
- Adaptive sync with smart timing based on posting patterns
- Desktop notification support (hidden until stable)
- In-app update checker with version comparison
- DPI-aware window geometry save/restore
- Search index with reader-writer executor split for concurrent access
- Settings UI with blog backup status, sync interval, and output folder picker
- About dialog with diagnostics and issue reporting
- Session expiration detection with automatic re-login prompt
- Comprehensive test suites: backend (83 tests), frontend (Vitest), E2E (Playwright)

### Changed
- Auth/sync flow follows pysaka CLI pattern with TokenManager integration
- FastAPI lifecycle migrated from deprecated `on_event` to `lifespan` context manager
- Folder picker uses async executor instead of blocking thread.join
- PriorityPool replaced with per-operation TCPConnector limits
- Structured logging uses keyword args instead of f-strings throughout
- Requires pysaka >= 0.2.0

### Fixed
- XSS vulnerability in search result snippets — now sanitized with DOMPurify
- Internal exception details no longer leaked in HTTP 500 responses
- `metadata_file` initialized in SyncService `__init__` with runtime guard
- `member_ids` query parameter validates integer conversion (400 vs 500)
- DPI scaling drift on window geometry save/restore
- Sync works immediately after re-login (no restart required)
- Session expiration properly redirects to login

### Security
- Search snippets sanitized with DOMPurify (ALLOWED_TAGS: mark only)
- HTTP 500 responses return generic message, full errors logged server-side
- Structured logging prevents credential leakage via f-strings

## [0.1.0] - 2026-01-11

### Added
- Initial SakaDesk GUI application
- Cross-platform support (Windows production, Linux/Mac development)
- Secure credential storage via Windows Credential Manager
- Browser-based OAuth authentication flow
- Real-time sync progress tracking with ETA
- Message viewing with media support (images, videos, voice)
- Audio playback with progress bar
- Scroll position restoration per chat
- Media dimension pre-calculation for smooth loading
- Chat list with member avatars and unread indicators
- Diagnostics endpoint for debugging
- Cross-platform build verification scripts
- GitHub Actions CI/CD pipeline

### Security
- API hardened against common vulnerabilities
- Rate limiting on sensitive endpoints
- Input validation and sanitization

[Unreleased]: https://github.com/xebjhm/SakaDesk/compare/v0.6.2...HEAD
[0.6.2]: https://github.com/xebjhm/SakaDesk/compare/v0.4.2...v0.6.2
<!-- 0.5.0 to 0.6.1 have no tag in this repository; their changes are part of the 0.6.2 comparison. -->
[0.6.1]: https://github.com/xebjhm/SakaDesk/compare/v0.4.2...v0.6.2
[0.6.0]: https://github.com/xebjhm/SakaDesk/compare/v0.4.2...v0.6.2
[0.5.2]: https://github.com/xebjhm/SakaDesk/compare/v0.4.2...v0.6.2
[0.5.1]: https://github.com/xebjhm/SakaDesk/compare/v0.4.2...v0.6.2
[0.5.0]: https://github.com/xebjhm/SakaDesk/compare/v0.4.2...v0.6.2
[0.4.2]: https://github.com/xebjhm/SakaDesk/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/xebjhm/SakaDesk/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/xebjhm/SakaDesk/compare/v0.3.4...v0.4.0
[0.3.4]: https://github.com/xebjhm/SakaDesk/compare/v0.3.3...v0.3.4
[0.3.3]: https://github.com/xebjhm/SakaDesk/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/xebjhm/SakaDesk/compare/v0.3.1...v0.3.2
[0.2.4]: https://github.com/xebjhm/SakaDesk/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/xebjhm/SakaDesk/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/xebjhm/SakaDesk/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/xebjhm/SakaDesk/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/xebjhm/SakaDesk/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/xebjhm/SakaDesk/releases/tag/v0.1.0
