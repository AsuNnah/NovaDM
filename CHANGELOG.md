# Changelog

All notable changes to NovaDM are listed here, newest first. Versions follow
[Semantic Versioning](https://semver.org/); each released version has a matching git tag
(`v0.1.0`, …), so you can go back to it with `git checkout v0.1.0`.

## [Unreleased]

## [1.11.2] — 2027-01-03

Security and stability; nothing looks different.

- **A video with a damaged sound track no longer freezes NovaDM** while it is downloaded (#307). The download stops with a
  clear message instead.
- **Electron 45.8.3** and newer versions of the packages NovaDM uses: a problem in js-yaml (reads the update file) and several
  in the build tools are fixed.
- Removed an internal command nothing used any more (#308).

## [1.11.1] — 2026-12-27

### New
- **Settings for six things that had none:** the home page (Tabs), and for downloads the number of tries, the wait between
  them, when to give up on a silent server and the smallest part (Downloads), and the torrent port (Torrents).
- **A [privacy policy](PRIVACY.md) and a list of [the software of others](THIRD-PARTY-NOTICES.txt) in NovaDM,** with their
  licences. Both are in Settings, About.

### Changed
- **A dragged tab follows the mouse and the other tabs slide aside,** instead of a line that showed where it would go. The
  same for a whole group, and for a tab that comes from another window. Escape puts it back.
- **The icons in the tab bar stand on one line,** and the arrow that lists and searches all tabs is at the far left, with
  its list under it.
- **Dropdown lists have room beside the words, round corners** and a short opening movement, everywhere in NovaDM. Their
  words line up with the chosen one.
- **The check for a new version no longer sends a random number that stays the same for an installation.** The update
  library added it by itself; NovaDM never used it.

## [1.11.0] — 2026-12-27

### New
- **Picture-in-picture.** A video keeps playing in a small window that stays on top while you use other tabs or
  programs. Use the button in **Videos on this page** or **Picture-in-picture** in a video's right-click menu; ask
  again to close it. It also finds a video inside an embedded player. Sites that turn it off say so.
- **Hide cookie banners** (Settings, Privacy; off by default). Hides the "we use cookies" banners with EasyList's
  cookie-banner list, updated with the ad lists. A hidden banner is not a "yes": the site gets no consent. With Guard
  off for a site, its banner shows again.
- **"Save a report" when a video isn't found** (Videos on this page, "Something missing?"). It saves what the page
  loaded (the type, size and kind of each response, each address cut to its site name; no page text, cookies or file
  names) to send instead of the link.

### Changed
- **Buttons show that they were pressed.** They shrink a little while held, and **Download** in **Videos on this page**
  says **Added** for two seconds once the download is taken (a second click does nothing meanwhile).
- **After switching Guard for a site,** the Guard panel says that one more reload may be needed: some sites remember
  their ad-block verdict for a while.

### Fixed: easier to use
- **More sites show their own tab icon** instead of the globe. NovaDM now judges an icon by its bytes, as a browser does:
  an `.ico` that the server labels `application/octet-stream` or not at all is shown, and icons up to 512 KB (was 64 KB).
  When an icon still fails, the reason (never the address) is noted in the diagnostics.
- **Closing a tab group while its name box is open no longer causes an error in the tab strip.**

### Fixed: downloads
- **A video manifest that asks for hundreds of thousands of parts no longer holds NovaDM up for over a second.** Each
  part's address is now worked out faster, and a stream is limited to 100,000 parts (55 hours of 2-second parts).

## [1.10.8] — 2026-12-24

### Fixed: ad blocker
- **An ad script that a filter list replaces with a harmless one now really gets it.** Until now the page got an error, which
  some sites use to find out that ads are blocked, or stop working after.
  This also goes for the page's own checks with `fetch()`, including HEAD requests.
- **An exception saved in My filters** (`site#@#…`) works at the next page load; until now it waited for a restart.

### Fixed: downloads
- **An archive with a password** is now said to need one at once, instead of "unpacking" for up to half an hour.
- **Recording a live WebM stream** no longer ends early when one part is missing on the server: the gap is skipped.
- **A video whose player hides its stream is found.** Some players name the playlist `playlist.txt` or `index.txt`
  instead of `.m3u8`; "Videos on this page" showed "None found yet" while the video played.

### Fixed: safer
- **The second half of a double-click no longer answers the next question.** When one question closes and another opens under
  the mouse, its buttons wait for a moment.
- When a download is sent on to another site, that site now learns only which site you came from, not the page.

### Fixed: sign-ins kept
- **"Restart to update" no longer signs you out of sites.** The installer closed NovaDM before it had saved the sign-ins
  that last until the browser closes (and paused downloads); now NovaDM closes first, then the installer starts.

### Fixed: easier to use
- **Sites behind a bot check show their own tab icon again**, not the globe; the same goes for History and bookmarks. The
  check refused NovaDM's own connection, so the icon is then asked for the way the page itself does.
- In Reader view, voice control now understands the names of the buttons A− and A+.

### Changed
- The automatic checks can now stop a change or a release, not only warn: for a wrong file, a security alert, a broken
  installer, a weak test. The ad blocker is tested in the running app, and every screen is looked at.

## [1.10.7] — 2026-12-23

### Fixed: downloads
- A download that started within a moment of answering another "New download" question showed its question, but the buttons
  did nothing. It now works like any other.
- When you paste several links, video streams in the list have a name and an address again.
- Grabbing a page's content finds the largest version of a picture on more sites.

### Fixed: other
- **Site extensions sometimes found nothing** because their hidden page was cleaned up while they were still working.
- Closing the window to the tray no longer says "still downloading" when nothing is.

### Changed
- Many more automatic tests, mostly for parts that had none.

## [1.10.6] — 2026-12-22

### Fixed: ad blocker
- **Rules that work inside a page's code (`+js(…)`) now also run in embedded frames**, where many video players are. Until now
  they only ran in the page itself, so a rule for such a player did nothing. A site exception in Guard covers the frames of
  that site's pages too.

### Fixed: easier to read and use
- At 200% page size, Bookmarks, the new tab page and Queues fit the window instead of scrolling sideways, and Downloads shows
  its title, buttons and file names, which were squeezed or cut off.
- Screen readers now say how many downloads are running and how many videos were found, and name the list of open tabs.
- The buttons in the address bar no longer overlap each other's edges.

### Changed
- Unused and copied code is gone. Nothing you see changes.

## [1.10.5] — 2026-12-22

A version of fixes: everything found by a full check of 1.10.4.

### Added
- **The page size in the address bar.** While a page is not at 100%, the address bar shows its size (for example 150%).
  Click it for −, + and Reset.

### Security
- Sign-in data of a video stream goes only to the site it belongs to, not to every server a playlist names.
- A saved site sign-in is sent over https only, or over plain http where you saved it for an `http://` address or a device
  on your own network.
- Scanning and the "from the internet" mark now also cover files the browser part saves itself, torrents whose name has a
  slash in it, and programs whose name only the server knows.
- An archive that can't be unpacked completely, or whose checksum is wrong, leaves no unpacked files.
- An imported backup can only bring ad-block rules that block or hide things.
- An extension update that wants more permissions asks you first. "No" keeps the version you have.
- Site extensions, extension updates, the webhook and the icons NovaDM loads all use the country profile's connection, or
  wait while it can't be used.
- NovaDM's browser extension (0.8.0) makes sure it is talking to NovaDM before it sends a link, a cookie or its key. It
  needs NovaDM 1.10.5: load the new `browser-extension` folder.
- A page can no longer stop NovaDM with a broken link or a huge video list.

### Fixed: private windows
- Page source, a middle-clicked bookmark, an allowed pop-up and "Open download page" stay in the private window.
- "Remember" for a pop-up of a private window is forgotten when it closes, and the problem report names no private sites.
- Icons and small pictures of private pages are loaded by the private window itself.

### Fixed: downloads
- **A finished file is never overwritten or deleted by another download** that has the same name: not when that one is
  cancelled, imported, or finishes later.
- **A live recording is kept** when a part is missing, the stream disappears or you press Retry.
- A low speed limit no longer ends video downloads as "stalled", and a limit on one download no longer slows the others.
- A web page that comes instead of the file is an error, not a finished download.
- A lost copy server or one failed first request no longer ends a download that can go on.
- Resume goes on where it was on servers with a "weak" file tag.
- Videos from servers that can't send parts of a file are saved once, not several times over, and videos whose format
  changes after an ad play to the end.
- Playlists that always come compressed are found, and a video of the page before is no longer listed on the next page.
- "Save sound only (.m4a)" works for videos with Opus sound.
- The PC no longer shuts down while an archive is being unpacked or after you started another download.
- Torrents: a removed one stops uploading, one slow answer is not a failure, and one paused while its details load still
  asks which files you want.
- Linux: very long names in Japanese, Chinese or Thai are shortened to what the disk accepts.
- Downloads tell other sites only which site they come from, not the full page address.

### Fixed: browsing
- `localhost:3000`, `192.168.1.1` and other addresses on your own network open without https when you type them. A public
  site that has no https opens too.
- A link in brackets, or with brackets in it, is pasted whole.
- A form that opens a new tab on the same site sends what you filled in.
- An error page or half an answer from an ad-block list server no longer replaces the good lists.
- A muted tab stays muted after it was unloaded, and new proxy settings work at once.
- Linux: links from other apps open as pages, and double-clicked `.torrent` and `.html` files open.
- The add-on check also says how many recent security reports have no version numbers yet.
- Smaller ones: program arguments with `\`, removing tracking parameters leaves the rest of the address as it was, "Bookmark
  all tabs" takes all tabs, and long download lists are drawn faster.

### Changed
- The app is a little smaller: documentation and source maps of its packages are left out.

## [1.10.4] — 2026-12-21

### Security
- **An ad-block list rule could run its own code in web pages.** The ad-block engine put rule arguments into a script
  without escaping one character (the backtick), so whoever controls a downloaded filter list, or a rule in My filters,
  could end the argument and add code. NovaDM now escapes it. Normal rules work as before.

## [1.10.3] — 2026-12-20

### Changed
- **Faster downloads from far-away HTTP/2 servers.** NovaDM's own connections were meant to use HTTP/1.1, but servers could
  pick HTTP/2, which allows little data on the way per connection. With 100 ms of delay, one connection went from 2 to
  30 MB/s in our test.
- After a server says it is busy, NovaDM opens one more connection at a time again once it has been stable for 30 seconds.
  Before, a short "busy" at the start left a download with fewer connections until its end.
- One failed connection no longer switches NovaDM's own connections off for that server until you restart the app. Two
  failures at different moments or a refusal do, for 10 minutes.
- Connections stay open for the next part of a download or stream, which saves setting up a new one for each part.
- Less work per received piece of a download.
- The font NovaDM brings along for Linux, a Latin subset of Microsoft's Selawik, is now called "NovaDM UI", as its
  license asks of changed versions. It looks the same.

### Security
- Electron 45.8.2, with Chromium 156.0.8078.159.
- The tools that build the installers use a fixed version of glob (CVE-2026-144291). NovaDM itself never contained it.

## [1.10.2] — 2026-12-20

### Fixed
- **A finished download could be damaged after a disk error.** When one write failed and the server then refused the next
  connection, the missing part was counted as written. A failed write now stops the download with an error; trying again
  continues from what is really in the file.
- Copies of a file on other servers are used only when their content matches. Before, the same size was enough, so two
  different files could be mixed. A file that changes on the server during a download now gives an error instead of a mix.
- Progress saved for a resume claims only what the disk confirmed, so a power cut can't leave a gap.
- A slow disk slows the download down; before, the rest of the file could pile up in memory.
- Resuming starts over when the file changed, also on servers that ignore the question whether it did.

### Security
- Cookies and sign-in headers of a download no longer follow a redirect from https to unencrypted http.
- Sign-in headers of a download stay with the server they were given for; copies on other servers no longer get them.
- Other copies of a video stream are looked up with Secure DNS, not the system's DNS.
- One more way to write a private network address (hexadecimal NAT64) is recognised as private.

## [1.10.1] — 2026-12-20

### Fixed
- YouTube downloads that stopped with "HTTP 403" or stood still: some of the links YouTube gives only serve the start of
  the file. NovaDM now notices, gets a new link by itself and goes on from the same place. This also helps when a link
  expires while a download is paused. Needs the yt-dlp add-on, which finds these videos in the first place.
- Videos with separate picture and sound download faster: neighbouring small pieces come in one request. A 480p YouTube
  video went from 4.1 to 5.2 MB/s on the test line.
- The speed shown falls to 0 when nothing arrives, instead of keeping the last speed, and the number of connections
  shown for these videos is the number really in use.
- **A page no longer freezes after a full-screen video.** In 1.10.0, NovaDM's empty panel layer stayed over the page when
  full screen ended, so clicks and scrolling never reached it.

### Removed
- The Download button that appeared over videos: it covered the site's own controls. Use "Videos on this page" in the
  toolbar.
- A little code and styling nothing used any more.

## [1.10.0] — 2026-12-20

### Changed
- **A new look for all of NovaDM, "Quiet Frame", with a new logo.** The window, menus, panels, dialogs and every page of
  NovaDM now share one set of colours, text sizes, icons and controls, in light, dark and private windows. The accent
  follows your system's colour unless you choose one.
- **Downloads:** states on the left (Running, Waiting, Needs attention, Finished), one line per file saying what is
  happening and what helps, a details side with a map of the parts, and the queues with their week on a page of their own.
- **Settings** has one short page per subject with its own address, and "Find a setting" searches them all (Ctrl+F).
- **History** groups visits by day; **Bookmarks** shows the folders at the side; a new tab lists your running downloads,
  bookmarks and latest pages; error pages show where the connection stopped: your PC, the address lookup or the site.
- Questions and notices are short, say what happened and offer the button that helps. Good news leaves by itself.
- Times are shown in 24 hours everywhere.
- The right-click menus start with the download ("Download link", "Download image", "Download video").
- Add-ons that aren't installed are listed in the menu; the menu button no longer carries a warning mark for them.

### Added
- The keyboard shortcuts are in the menu and in Settings → About, as a list of their own (Ctrl+/).
- Bookmarks can be moved with Ctrl+Up and Ctrl+Down, and lists, menus and dialogs work with the arrow keys.

### Fixed
- **A flagged download is no longer opened with one click.** In the Downloads page and panel, a file the virus scan
  flagged as a threat, or whose checksum doesn't match, now opens its folder instead of the file itself, as the
  "Download finished" notification already did. The same holds while the scan or checksum check is still running.
  This matters most on Linux, where ClamAV reports a threat but leaves the file in place.
- A virus scan or checksum check cut short by closing NovaDM now shows "did not finish" instead of looking like a
  file that was never checked (or staying at "Checking checksum…" for good).
- **Unticking every day no longer makes a queue run every day.** A queue schedule with no days was saved the
  same way as "every day"; the last ticked day now stays ticked.
- Saved sign-ins are put back together at start, so the first tab waits less.
- "Folder…" on a download that didn't fit on the disk keeps its checksum, speed limit and queue.
- **Ads are blocked sooner on a new install.** One list server that didn't answer kept blocking off for minutes; blocking
  now starts with the main lists and the extra list joins when it arrives. The check for deceptive sites no longer needs
  both of its list servers either.
- With more than one window open, a site's question (camera, microphone, location, opening another app) now shows in the
  window of the tab that asks; it always came up in the first window.
- Two sites asking at the same time can't be mixed up: the older question closes, and an answer only counts for the
  question it was given to.

### Security
- Updated packages with known problems: `semver` (used by the updater) and, in the build tools only, `tar`, `minimatch`
  and `glob`.

(1.9.8 was not released on its own; its fixes are in this version.)

## [1.9.7] — 2026-12-17

### Fixed
- **Sites no longer sign you out when NovaDM closes.** Many sites keep a sign-in only "for this session", and
  NovaDM lost those at every close. Like Chrome's "Continue where you left off", NovaDM now keeps them while
  **Settings → Tabs → Open the tabs from last time** is on. They are stored encrypted by Windows, are put back once
  at the next start, and are never kept when "clear cookies when NovaDM closes" is on or for private windows.
- A sign-in made just before closing NovaDM is now written to disk before it closes.

### Updated
- Electron 45.6.2 → 45.7.0 (security fixes from Chromium, V8, Skia and others); tldts-experimental 7.6.6 → 7.6.7.

## [1.9.6] — 2026-12-12

### Changed
- **Faster downloads on difficult servers.** Ideas from the open-source Mister Download Manager, measured on a
  local test server with network trouble (median of 5 runs, old → new):
  - A server or proxy that keeps cutting connections: **4.2× faster** (8.1 s → 1.9 s). A cut connection now goes on
    from where it stopped at once, instead of waiting longer after each cut.
  - A slow-to-answer server (150 ms): **1.7× faster**. All connections start at once instead of being added one
    step per second.
  - A server that limits each connection: **1.35× faster**.
  - One connection much slower than the others: it now reconnects for the rest of its part (1.13× faster).
  - Fast servers and small files: as fast as before.
  - On one line shared by all connections, the bench measured about 9% slower (8 connections instead of the 2 the
    old slow start stopped at). If your downloads feel slower, set fewer connections in Settings → Downloads.

## [1.9.5] — 2026-12-12

### Fixed
- **Videos whose first copy doesn't answer can be downloaded again.** Some players list several copies of a video;
  when the one they try first doesn't answer, NovaDM found no video on the page. It now offers the next copy the page
  lists, as the player itself does.

### Changed
- **Parts taken from another copy of a video come in faster:** NovaDM uses twice your connection setting for them
  (at most 32), since such servers are slow per connection.

## [1.9.4] — 2026-12-12

### Fixed
- **Stream downloads no longer stop with "HTTP 404" when a video's host has lost some of its parts.** Some video sites
  keep several copies of a video; when a part of one copy is gone, their own player moves to the next copy. NovaDM knew
  only the first copy and stopped at the first missing part, every time. It now reads the other copies from the player's
  script and takes just the missing parts from there, after checking that the copy is the same video. Parts that such a
  host replaced with a tiny placeholder picture are fetched the same way; before, they left silent gaps of some seconds.
  To continue a download that already stopped this way, use **Refresh link**.

## [1.9.3] — 2026-12-11

### Fixed
- **YouTube videos no longer stop part-way with "Something went wrong. Refresh or try again later."** Long videos
  stopped about 40 seconds in, with the ad blocker on or off. YouTube expects a few browser details that Chrome gives
  every page and NovaDM's Electron base didn't; NovaDM now gives them too. In tests, videos that used to stop at
  40 seconds played on without the error.

## [1.9.2] — 2026-12-11

Stream downloads that a site's server refused part-way, and sign-ins on Linux that waited for a security key.

### Fixed
- **Stream downloads no longer stop at the same part every time.** Some video sites refuse NovaDM's own fast
  connections for a stream's parts (NovaDM opens those when it fetches many parts at once), so a download stopped
  early with "HTTP 404", also when started again. NovaDM now fetches a refused part through the browser's connection
  and keeps the rest of that download there.
- **Linux: sign-ins that ask for a passkey or security key no longer get stuck.** NovaDM on Linux has no window for
  passkeys, so such a request waited forever with nothing on screen (a Microsoft sign-in, for example). Sites are now
  told that passkeys aren't available here and offer the password instead. Windows uses its own Windows Security
  window, as before.

## [1.9.1] — 2026-12-06

Safer downloads, smoother YouTube, and a release page with a download table for each system.

### Fixed
- **YouTube no longer stays on a black player.** A video clicked inside YouTube (a related video, for example) could
  sit on an empty player for many seconds until the page was reloaded. The ad blocker's YouTube rules now run before
  the page's own code, as in uBlock Origin; in tests a clicked video starts in 1–3 seconds.
- **A web page can't start downloads by itself.** The Download button NovaDM shows over a page's video now reacts only
  to a real click: a page's script could press it again and again and fill the disk.
- **A broken or hostile stream can't crash NovaDM.** A stream part or key that never ends stops at a size limit
  instead of filling memory.
- **No silently corrupted files.** When a server sends back a different part of the file than asked (or a part of
  another file), NovaDM no longer writes it into the download: it retries, and stops with an error if the server keeps
  doing it. A resumed download that gets the wrong part starts over.

- **Panels don't follow you to the next tab.** The list of the page's videos and files, Guard, History and the menu
  now close when you switch tabs, as the Downloads panel already did (a page's question waiting for an answer stays).

### Changed
- **More file types are virus-scanned by default:** scripts and other files that run when opened (.scr, .ps1, .vbs,
  .js, .hta, .jar, .lnk, .reg on Windows; .sh, .run, .bin, .desktop on Linux) count as programs.
- **Site extensions can't claim a whole domain ending** such as `*.com` or `*.co.uk`; a wildcard under one site still
  works.
- **On Linux, the torrent helper's password is no longer visible to other accounts** on the same computer: aria2 reads
  it from a private file instead of its command line.
- **The release page starts with a download table** (Windows installer and portable, Linux .deb), then install lines,
  what's new and the checksums.

## [1.9.0] — 2026-12-04

NovaDM on Linux: a .deb for Ubuntu 24.04 and newer with the same features as on Windows.

### Added
- **Linux package** (`NovaDM-1.9.0-amd64.deb`, x86-64). Install with `sudo apt install ./NovaDM-1.9.0-amd64.deb`:
  it adds NovaDM to the app menu as a web browser, opens web pages, `novadm:` and magnet links and .torrent files
  when you choose it, sets up Chromium's sandbox (an AppArmor rule on Ubuntu 24.04), and brings aria2 and bsdtar
  with it.
- **Updates on Linux.** NovaDM downloads the new .deb in the background, checks its SHA-512, and installs it when you
  click **Restart to update** (the system asks for your password).
- **Add-ons on Linux.** yt-dlp and FFmpeg install from the same official releases as on Windows (yt-dlp_linux,
  FFmpeg's linux64 LGPL build), checked against the same checksum lists. aria2 is the system's. **Use my own…**
  accepts any program.
- **Virus scan on Linux** with ClamAV when it is installed (`sudo apt install clamav`); without it the Downloads list
  says "Not scanned".
- **Start when you sign in**, **shut down / sleep when downloads finish** and **unpack archives** work on Linux too.

### Changed
- Settings uses Linux words on Linux ("Like the system", "your keyring"). "Mark downloaded files as coming from the
  internet" is Windows-only and hidden there.

### Known limits on Linux
- Electron checks that its app code is unchanged (asar integrity) only on Windows and macOS. On Linux, NovaDM's files
  belong to root after installing, so other programs can't change them without your password.
- Saved sign-ins (cookies) are encrypted with your desktop's keyring (GNOME Keyring, KWallet). On a desktop without
  one, Chromium falls back to a fixed key that protects nothing.

## [1.8.6] — 2026-12-01

### Fixed
- **Toolbar panels open under their button every time.** 1.8.5 fixed this only for a click on the button: opened
  from the ☰ menu, by a shortcut or by "download the video", Downloads, Detected media and History still opened
  60–70 px to the left, and a panel left open while the window was resized stayed behind.

- **yt-dlp shows as ready right after installing**, even when its first start is slow (it unpacks itself, and
  Windows scans a new program).

### Changed
- **The Downloads panel closes when you switch tabs.**

## [1.8.5] — 2026-11-30

Add-ons and upkeep: a way back from a broken add-on update, the real add-ons and the browser extension in the tests,
and newer parts underneath.

### Added
- **Go back after an add-on update.** Updating yt-dlp or FFmpeg now keeps the copy it replaced. If the new one
  doesn't work, Settings → Add-ons → **Go back to <version>** puts the old one back. Remove deletes both copies.
  (aria2 is pinned to one tested build, so there is nothing to go back to.)

### Fixed
- **Toolbar panels open under their button.** Downloads, Detected media and History opened about 60–70 px to the left
  of their button; each panel now lines up with the button that opened it.
- **FFmpeg shows as installed right after installing.** When the first start of the new copy was slow (Windows scans
  a new program), Settings could show it as not installed until NovaDM restarted.
- **Find with yt-dlp offers a video when yt-dlp can't tell its codecs**, as for a link straight to the video file.

### Changed
- Electron 45.5.0 (security and bug fixes from Chromium), undici 8.14.0, tldts 7.6.4.
- The tests now install and run the real yt-dlp, FFmpeg and aria2 on Windows, and load the browser extension in a
  real Google Chrome, instead of only stand-ins.
- Internal: the part that decides how a found video is downloaded moved out of the app's largest file, with a test.

## [1.8.4] — 2026-11-29

Faster and leaner: the remaining fixes from the review of the whole app, for things that were slow or annoying, and
less code to look after.

### Fixed
- **A reopened tab comes back where it was.** Ctrl+Shift+T (or Recently closed) puts a closed tab back in its old
  place, so the 2nd tab returns as the 2nd tab, not as the last one. It also comes back pinned if it was pinned, and
  in its group (made again if it was the group's last tab), and in its own window, which comes to the front.
- **Double-clicking a finished download's name opens it once.** It opened three times, so an installer started three
  times.
- **The toolbar Downloads panel no longer redraws under your hands.** While you type a link or press a button in it,
  the progress waits; it catches up as soon as you let go. Before, a link being typed was wiped and clicks were lost.
  The panel lists up to 30 downloads, unfinished ones first (Show all downloads has the rest).
- **Pages with lots of media keep detecting new videos.** A feed or single-page site stopped listing anything after
  200 items; the oldest one now makes room.
- **Big bookmark collections stay fast.** Checking whether each open tab is bookmarked no longer goes through every
  bookmark, and deleting or moving many bookmarks at once sends one update instead of one per bookmark.
- **Resuming a stream after *Refresh link* starts over if the site now gives another quality**, instead of mixing two
  qualities in one file when both have the same number of parts.
- **A country profile that is on but missing blocks yt-dlp and torrents too**, as it already blocked browsing. This
  could only happen with a hand-edited settings file.

### Changed
- The toolbar panel and the Downloads page show sizes the same way ("15.3 MB").
- Over 100 lines of unused or copied code removed; the add-on install, remove and choose actions for yt-dlp, FFmpeg
  and aria2 are one piece of code instead of three copies.

## [1.8.3] — 2026-11-24

Close the security gaps: fixes from the same review of the whole app, for places where a site, a file or a backup
could get more than you allowed, or private browsing left a trace.

### Fixed
- **A site extension can read only the sites it lists.** Before, a site it was allowed on could redirect it to any
  other site, which it then read with your cookies.
- **"Open in another app" names the kind of link** ("open zoommtg: links in another app"), and your answer counts for
  that kind of link only, not for every app the site might open later. Remember is no longer ticked for you. Link
  types Windows uses to run tools or search your files (`ms-msdt:`, `search-ms:`, `ms-officecmd:` and a few others,
  and `file:`) are refused without asking.
- **Importing a backup can only make NovaDM stricter.** It brings your preferences (looks, search, download speed and
  queues, file types, the blocking rules in My filters) and a protection setting only where the backup's value is the
  stricter one. Proxy, Secure DNS, folders, site permissions and exceptions, sign-ins, what runs after downloads (a
  program, or shutting the PC down) and what NovaDM opens to other apps never come in, so a backup from someone else can't turn your protection off or send your traffic
  elsewhere.
- **Every file of a multi-file torrent gets the Mark of the Web**, so Windows warns before opening a program from it.
  Before, only the folder was marked, which Windows ignores.
- **Windows shutdown or sign-out no longer loses your last changes**, and *When NovaDM closes, clear…* runs at the
  next start if Windows ended NovaDM before it could.
- **Guard switches in a private window stay private.** Turning Guard, Guard Extended or the pop-up blocker off (or
  always allowing a site's pop-ups) in a private window lasts until the private window closes and is never saved;
  normal windows keep their own switches.
- **The problem report leaves out My filters and the address of a crashed private tab.**
- **Clearing history also clears Recently closed** for the same time range.
- **Windows' reserved names are caught in every form** (`aux.tar.gz`, `CONIN$`, `COM¹`), so such a download is
  renamed instead of failing.
- **A command shell or script host can't be the after-download program** (`cmd`, PowerShell, `wscript`, `cscript`,
  `mshta`, `bash`, `wsl`), as `.bat` and `.cmd` files already couldn't.
- **Files a server stores compressed** (a `.tar.gz` some servers send with `Content-Encoding: gzip`) download instead
  of staying at "connecting".
- **Ad-block lists stay current in a session that runs for days**: they are refreshed while NovaDM runs, not only at
  start.

## [1.8.2] — 2026-11-24

Don't lose downloads: fixes from a review of the whole app, for the ways a download or a finished file could be lost
or damaged.

### Fixed
- **Cancelling a torrent no longer deletes a whole folder.** It deletes only the files that torrent downloaded and its
  `.aria2` progress file, then the folders it leaves empty. Before, it deleted the folder with the torrent's name, which
  could hold an earlier finished copy or your own files.
- **A torrent can't point outside your download folder.** A torrent whose name contains `..\` is no longer moved to
  that path, and nothing outside the download folder is ever deleted for it.
- **The same torrent is listed once.** Adding a torrent that is already in the list continues that one (a finished one
  is checked and its missing files downloaded again) instead of adding a second copy into the same folder.
- **Pause and resume while a download is still connecting** can no longer damage the file: a paused download's late
  server answer no longer empties the partial file the resumed download is writing.
- **Two downloads can no longer write into one file** when a server names a download the same as one that is still
  waiting in the queue.
- **Servers that say they can send parts of a file, but always send all of it,** no longer make the download ask
  again in a loop forever: it finishes on one connection.
- **Empty files** download as empty files instead of failing with "HTTP 416".
- **Joining WebM video and sound never replaces an existing `.mkv`**, and a failed join keeps the downloaded parts,
  so Retry joins again instead of downloading everything again.
- **History and open tabs are saved during long sessions.** A tab whose title kept changing (a chat counter) could
  keep them from being saved until NovaDM closed, so a crash or power cut lost them.
- **Download progress no longer freezes** for several seconds while three or more downloads run.

### Changed
- The toolbar Downloads panel shows Remove (✕) only on finished downloads. Cancelling a download that isn't finished
  deletes its partial file, so that stays on the Downloads page, which asks first.

## [1.8.1] — 2026-11-15

Hide your country, with the fixes from the known-issue list.

### Added
- **Country profiles** (Settings → Country profiles). A profile is a proxy or VPN exit you have (HTTP, HTTPS or
  SOCKS5, with an optional sign-in; the password is encrypted), with the country, time zone and language sites
  should see. Choosing a country fills in its usual time zone and language.
- **Browse from** in the Guard panel switches between *Your connection* and a profile, at once and without a restart.
  While a profile is on, every tab gets the profile's time zone and language, and location requests are refused.
  A chip on the toolbar names the profile in use.
- **Check what sites see** (Guard panel): asks Cloudflare, only when pressed, which address and country it sees
  through the current route, and shows the time zone, language, WebRTC and location results. A country that
  differs from the profile's is shown as a warning.

### Changed
- **Guard off for a site now turns off the other protections for it too**: tracking-code removal, HTTPS upgrade,
  redirect skipping and AMP redirects are skipped for that site's pages and frames, as in Brave. Third-party cookie
  blocking stays on for every site (Electron has no per-site exception).
- **One history row per page:** visits in a row to the same page show once, with a count, in the History panel and
  the address bar; Cloudflare's "Just a moment…" check pages are not recorded. The full History page still lists
  each visit.

### Fixed
- **History panel and address-bar rows** start at the left again (1.8.0 pushed their text to the right).

### Security
- **A profile fails closed.** While a profile is on, nothing NovaDM sends goes around its proxy: if the proxy stops,
  pages show *The proxy isn't answering* with a way back to your connection, instead of loading directly. The
  ad-block and phishing list updates and the Secure DNS check go through the same route, and yt-dlp uses the proxy.
  Torrents wait: their peers connect directly, so torrents pause while a profile is on; resume them after switching back.
- **Behind any proxy, site icons and video playlists no longer look up the site's name outside the proxy**; the
  proxy resolves it, as it does for pages.
- Profile passwords are not put in backup files, and a backup can't switch a profile on.
- Build tools only: glob 14.0.2 and minimatch 11.0.1 (code-scanning alerts).

## [1.8.0] — 2026-11-09

Trust and safety: certificate warnings that can't be clicked past on sites that ask for HTTPS only, sites you choose
forgotten when NovaDM closes, a Secure DNS that never falls back if you say so, and your own ad-block rules.

### Added
- **Forget this site when NovaDM closes** (Guard panel, normal windows). That site's cookies and site data,
  sub-domains included, are deleted when NovaDM closes, and again at the next start in case it didn't close normally. Settings → Privacy
  lists these sites, each with a remove button.
- **Strict only** for Secure DNS (Settings → Privacy). If the secure DNS servers can't be reached, pages don't load,
  instead of NovaDM using your network's DNS.
- **A warning when Secure DNS falls back** to your network's DNS: a mark on the Guard button and a line in the Guard
  panel with a link to the setting. It goes away when Secure DNS works again.
- **My filters** (Settings → Privacy): your own ad-block rules, one per line, applied on Save without a restart.
  It says how many rules are on and which lines it didn't understand. At most 2,000 lines (64 KB); kept only in
  your settings, and still applied after the lists update.

### Changed
- **A simpler Guard panel:** switches for Guard on this site, Guard Extended, pop-ups and forgetting the site, and a
  link to all Guard settings. Turning ad blocking off everywhere is in Settings only.
- **Sites are grouped with the full Public Suffix List**, so two people's pages on the same shared host (blog and
  hosting services) count as different sites for Guard, pop-ups, permissions and forgetting. A page on such a host
  starts with the default settings once.

### Security
- **No *Proceed (unsafe)* on sites that ask for HTTPS only.** A site that sent `Strict-Transport-Security` over a
  valid connection is remembered (`hsts.json`; private windows in memory only) and its certificate warning has no way
  past it, as in Chrome. Clearing all history clears the list.
- **Video playlists and site icons connect to the address that was checked.** A site could answer a public address
  first and an address on your own network next (DNS rebinding); NovaDM now looks the name up once and connects to
  that answer. Only a page on a literal private address or a local name (such as `localhost` or `.local`) may fetch
  from your own network; a site whose name points there does not count as local any more.
- **NovaDM's own pages load from an `app://` address** instead of files on disk, and only NovaDM's own page files
  can be loaded from it. Internal calls are trusted by that address, and the Electron switch that gave every
  `file://` page extra rights is off. `novadm://` addresses work as before.
- **A private window's History page shows nothing** from normal browsing, and its buttons can't remove, clear or
  open normal history.

### Fixed
- **Downloads from a site whose certificate you accepted** (*Proceed (unsafe)*, normal windows) now work with
  NovaDM's fast engine too, when no proxy is set. It accepts only that exact certificate.
- **Uninstalling removes the `novadm:` link**, and the `magnet:` link when it still opens NovaDM. Updating keeps both.

## [1.7.14] — 2026-11-09

A History panel on the toolbar, and the toolbar itself now runs sandboxed. Planned as 1.7.13; the two versions
swapped on 2026-11-09, so the core and IPC fixes shipped first as 1.7.13.

### Added
- **History button** (a clock, next to the extension buttons) and **Ctrl+Shift+H** open a History panel under it; the
  same key or Esc closes it. Ctrl+H still opens the full History page.
  - A search box, ready to type in, filters as you type.
  - **All:** your visits by day (*Today*, *Yesterday*, then dates), each with the site's icon, the title and the time.
    Click opens the page here, Ctrl+click or middle click in a new tab; × removes that one visit.
  - **Recently closed:** the tabs and windows Ctrl+Shift+T would bring back, newest first, with the time they closed.
    Click reopens *that* one, not only the last.
  - The trash button and the … menu open the full History page or its *Clear browsing data* box.
- **One small icon per site** for the panel, kept in `site-icons.json` (at most 500 sites, 64 KB each). It is learned
  only when a normal tab shows its icon, never because the panel opened; private tabs never add to it, and clearing
  history clears it too.

### Security
- **The toolbar runs sandboxed**, like NovaDM's other views. Extension buttons keep working.
- **A private window's History panel shows nothing** from normal browsing: no visits and no closed tabs.

## [1.7.13] — 2026-11-09

Safer backups, errors you can see, and the local API key kept encrypted. Planned as 1.7.14; renumbered so the
version after 1.7.12 is 1.7.13 (the History panel moved to 1.7.14).

### Security
- **A backup file could choose where its downloads are saved.** A crafted backup could add a download pointing at any
  file on the PC, so *Delete* removed that file and resuming overwrote it. Imported downloads now stay in your
  download folder, and a backup no longer sets the download folder itself. A download you had saved elsewhere (a
  site rule's folder, *Save as*) comes back in the download folder under its name.
- **Backups no longer carry the program that runs after each download**, its arguments or the webhook. A backup made
  by someone else can't set them. Backups also leave out proxy sign-in headers now, like cookies and authorization,
  and importing drops any sign-in headers a hand-made backup file carries.
- **The local API key is stored encrypted by Windows**, like the proxy and site passwords; an older key moves over by
  itself and keeps working with the browser extension. The Settings page only gets it while the API is on. A saved
  key Windows can't read (another account) is kept, not replaced: the API refuses calls until it can, or until you
  make a new key.
- **What yt-dlp found on private pages** (page address, title, video links) is now forgotten when the private window
  closes, instead of when NovaDM closes.

### Fixed
- **Export, Report a problem and Open torrent** said nothing when the file couldn't be saved or read. They now show why.
- **Starting NovaDM a second time in its first moments** (opening a link or a .torrent file) no longer throws an error.

### Changed
- The release check for personal data reads the built app file by file, so a change in how it is packed can't make the
  check pass by finding nothing.

## [1.7.12] — 2026-11-06

Known-bug fixes: private tabs keep to their own session, and fewer traces are left behind.

### Fixed
- **Private tabs: video playlists, grabber downloads and grabber previews used the normal session.** NovaDM's own
  request for a stream playlist, the content grabber's thumbnails and the files it downloads were sent with the cookies
  of normal browsing, and grabber downloads from a private tab were saved in the downloads list. They now use the
  private window's session, and those downloads leave no entry behind, like other private downloads.
- **Certificate exceptions made in a private window** ("Proceed (unsafe)") were kept until NovaDM closed. They are now
  forgotten when the private window closes, together with its open connections.
- **Files unpacked from a downloaded archive had no Mark of the Web.** Each unpacked file now gets the archive's mark,
  so Windows SmartScreen and Office Protected View check them too.
- **Finished downloads kept their sign-in headers** (cookie, authorization, proxy authorization) in `downloads.json`,
  also for joined video + audio downloads. They are no longer saved once a download is done; unfinished downloads keep
  them so they can resume.
- **"Download again" on a private download** started a normal download. It now stays private.
- **Downloads page:** *Remove from list* with unfinished downloads ticked now says why those stay, instead of
  skipping them silently.
- **Settings text:** the update option now says that the installed version downloads a new release in the background
  and installs it when NovaDM closes (the portable version only shows it).
- The New download dialog's checksum hint now names SHA-512, which already worked.

### Removed
- The unused `hls.js` package (NovaDM reads playlists with its own code), so it no longer ships in the installer.

## [1.7.11] — 2026-11-01

### Fixed
- **The + button in a private window opened a normal tab** (in the normal window), as did Alt+Enter in its address
  bar. Both now open a private tab in the private window. Ctrl+T was already right.

## [1.7.10] — 2026-10-30

Electron 45.1.0, and passwords stored the way Electron 46 will require.

### Changed
- **Electron 45.0.0 → 45.1.0** (Chromium 156.0.8078.49). Fixes NovaDM benefits from: extension requests no longer stall on a
  blocking `webRequest` listener, extension events reach their background workers, clearing a site's data no longer
  unregisters extension workers, and malformed `app.asar` files are handled safely.
- **Proxy and site passwords use Electron's new asynchronous encryption.** Electron 45 deprecates the synchronous
  `safeStorage` calls NovaDM used and removes them in Electron 46. Saved passwords stay readable (nothing to re-enter);
  decrypted passwords are kept in memory while NovaDM runs, as before, now filled in once at start and whenever the
  setting changes.

## [1.7.9] — 2026-10-26

Private windows keep normal browsing out of them.

### Fixed
- **The address bar of a private window no longer suggests pages from your history.** It still suggests your
  bookmarks (the bookmarks bar is shown in private windows too), as in Chrome.
- **Ctrl+Shift+T and "Reopen closed tab" in a private window no longer bring back a tab closed in a normal window**
  (and switch you to it). In a normal window they work as before.
- **A private window's downloads button lists and counts only the downloads started in private tabs.** Before, it
  showed every download, normal ones included. Normal windows list everything, as before.
- **A site you allowed in a normal window (notifications, camera, microphone, location…) asks again in a private
  tab.** A site you blocked stays blocked there. "Remember my choice" in a private tab is no longer saved to your
  settings: it lasts until the private window closes.
- **The private new-tab page gets only its own counters** (ads and pop-ups blocked, downloads), starting from zero
  each time a private window opens. Before, it could read the totals of all your browsing, though it did not show them.
- **"Ads blocked" no longer counts a tab's counter going back to zero** as a block.

## [1.7.8] — 2026-10-25

Fixes found in a problem report: a long video download that stopped halfway, and errors in the report itself.

### Fixed
- **A video download whose parts failed no longer freezes silently.** When one part of a streamed video failed for
  good (or a write to disk failed), the download was left saying "downloading", with no connections, no speed and
  no message, until you paused it. This affected streamed (HLS) videos and videos whose picture and sound are
  downloaded separately and joined, in every version so far. It now ends as "Failed: …", with the reason and the
  Retry button, and what was already saved is kept.
- **A server having a bad spell no longer ends a long video download.** Servers sometimes answer "HTTP 500" for
  a few minutes in a row. After the quick retries (about 3 minutes), a part that keeps failing for such a reason
  (HTTP 5xx, time-outs, lost connections) is now tried for up to 15 minutes more while the other connections go on,
  and the list says "Server problem (HTTP 500), trying again". An answer that is a real "no" (403, 404, 410:
  the link has expired or is forbidden) still stops the download at once. Pausing no longer waits for a retry delay.
- **The tab strip no longer logs "ResizeObserver loop completed with undelivered notifications"** (new in 1.7.7:
  it happened while tabs were restored, or when the window was resized across the point where the tabs stop fitting).
- **Problem reports no longer list adverts that the ad blocker stopped as errors** ("Failed to load URL … with error:
  ERR_BLOCKED_BY_CLIENT" or "ERR_ABORTED"). Pages that really failed to load still appear.

## [1.7.7] — 2026-10-25

Tabs you can reach when there are many, pop-ups you can block for good on one site, bookmarks you can drag, menu pages that open once, a clearer name for the Tor-style protection, a softer white, and a more honest FFmpeg line in Settings → About.

### Added
- **Always block pop-ups on one site.** The Guard button has a new choice, "Always block pop-ups on this site":
  the pop-ups and new tabs that site opens on its own, and its links that open another site (the usual click-under
  trick), are blocked without asking. Your own Ctrl or middle clicks and links within the site still work, and the
  button undoes it. The question NovaDM asks now remembers "Block" too (before, "Remember" only worked for "Open"),
  and Settings → Privacy explains it.
- **Too many tabs: the strip scrolls, and a ▾ button lists them all.** Before, tabs that did not fit were cut off
  behind the + button and could not be reached. The mouse wheel or a trackpad scrolls the strip, the tab you switch to
  is always brought into view, and the ▾ button (shown only when tabs don't fit) opens the list of all tabs with a
  search box (Ctrl+Shift+A, as before).

### Fixed
- **Dragging a bookmark on the bookmarks bar to rearrange it works with a real mouse.** A bookmark opened (and a
  folder's menu appeared) the moment the button went down, in the way of every drag; they now open on click.
- **Dragging scrolls.** Dragging a bookmark toward the top or bottom of the Bookmarks page scrolls the page, and dragging
  a tab toward either end of the tab strip scrolls the strip, so you can drop on a place that is out of sight.

### Changed
- **The bookmark star says where the bookmark is** (its tooltip: the bookmarks bar, Other bookmarks, or the folder), so
  a page that is already in your bookmarks, for example imported from another browser or added with "Bookmark all
  tabs", is easy to recognise.
- **The light theme uses #FAFAFA instead of pure white** for cards, menus, panels and the find bar (softer on the
  eyes). The page background and the dark theme are unchanged, and white text on buttons stays white.
- **Settings, Downloads, Bookmarks and History open once per window.** Choosing one from the menu while it is
  already open now goes to that tab instead of opening a second one (the keyboard shortcuts and the
  notifications already did). Asking for Settings → About or Add-ons while Settings is open takes that tab to the
  section. Real web pages and the new-tab page still open a new tab every time.
- **"Tor-style protection" is now called Guard Extended** (the button in the Guard panel, Settings, the README):
  the fingerprinting protection and the Standard / Safer / Safest security levels, working as before, and your
  choices are kept. Settings now says the levels are modelled on Tor Browser's and that NovaDM does not use the
  Tor network.
- **Settings → About says more about FFmpeg.** "Up to date" no longer hides that FFmpeg's branch (9.0) has newer
  bug fixes than your build: it says how many, and offers the update (the newest daily build). When the known
  problems listed for FFmpeg are against the newest release, it says that no release with a fix exists yet and that
  the list goes by release number only.

## [1.7.6] — 2026-10-25

Security update: a new browser engine and a network library fix. No changes to how NovaDM works.

### Security
- **Browser engine updated to Electron 45.0.0** (Chromium 156.0.8078.48, Node 24.22.0, from Electron 44.7.2).
  Electron 44.7.2 has a known high-severity security problem (CVE-2026-115570, listed by OSV.dev) that 45.0.0 does
  not have, and the new Chromium carries the newest browser security fixes. NovaDM's own pages, extensions, pop-ups,
  site permissions and downloads were checked against what changed in Electron 45; none of it needed a change in NovaDM.
- **The network library `undici` updated to 8.12.3** (from 8.11.2), which fixes three advisories: a server answering
  with an excessive number of content encodings could cause an unhandled error, one parser could use unbounded memory,
  and one integrity check could be bypassed. The fast (multi-connection) downloads use this library.

## [1.7.5] — 2026-10-23

Fixes for three issues found by a security review of the code.

### Security
- **A page on the internet can no longer make NovaDM ask for addresses on your PC or home network** (issue #33).
  NovaDM checks the video playlists a page shows (and fetches a bookmarked page's icon). It now refuses
  `127.0.0.1`, `localhost`, `192.168.x.x`, `10.x.x.x`, `169.254.x.x`, `172.16–31.x.x`, link-local and similar
  addresses when the page that named them is on the internet, also when a redirect points there. A page that is
  itself on your PC or home network (a media server at home) works as before.
- **Fast (multi-connection) downloads no longer send sign-in headers to another site after a redirect** (issue #32):
  `Authorization`, API keys and tokens given with a download stay with the host they were given for, as they
  already did for the normal download path.

### Fixed
- **Importing a very large or very deeply nested bookmarks file no longer freezes or crashes NovaDM** (issue #34).
  Folders nested more than 64 levels deep, and files beyond 200,000 entries, are cut off, and importing is far
  faster (80,000 bookmarks: from over a minute to well under a second).

## [1.7.4] — 2026-10-16

Fixes from a bug hunt through the code and the in-app tests.

### Fixed
- **Ctrl+Shift+T after closing a window brings the whole window back again** (since 1.6.1 it could bring back
  a single tab in the window you were in). Closing a window that was not in front also listed each of its tabs
  as separately closed.
- **Sites that share a host name are no longer treated as one site.** Turning Shields or the site protection off,
  allowing pop-ups, or choosing "Proceed anyway" on a phishing warning for one `*.github.io`, `*.pages.dev`,
  `*.netlify.app`, `*.vercel.app`, `*.blogspot.com` … site no longer applies to every site under that name
  (and their fingerprint noise is no longer shared).
- **Bookmarking from a private tab no longer uses your normal cookies** when it fetches the site's icon.
- **A download given with its own cookie keeps it across redirects on the same site** (browser extension, local
  API, pasted curl command; it was dropped at the first redirect). **Sign-in headers** (`Authorization`, API keys)
  of such a download are no longer sent on to another host after a redirect.
- **In a page's own fullscreen, F11 and Ctrl+L work**: F11 ends the page's fullscreen, and Ctrl+L brings the toolbar
  back before it takes the keyboard (the address bar was invisible but still typed into).
- **`&` in menus**: a bookmark, tab group or window called "News & more" no longer shows as "News more" in NovaDM's
  menus.
- **Saved file names** no longer keep text-direction overrides or invisible characters, which could make
  an `.exe` look like a `.jpg` in Explorer. Download names sent in other charsets (`filename*=iso-8859-1''…`)
  are read correctly.
- **Importing a bookmarks file** now reads titles with `&#8217;`-style and named entities, and bookmarks written with
  single quotes or without quotes around the address (they were skipped).
- **Right-click → Open link in new tab** puts the tab next to the page and in its tab group, as Ctrl+click does.
- **Spell checking**: misspelled words now offer corrections, "Add to dictionary" and "No spelling suggestions" in
  the right-click menu.
- **Memory protection** counts each process's private memory, not its working set (which counts shared pages
  again for every process), so tabs are not unloaded earlier than needed.
- **After-download scan**: when Microsoft Defender is turned off because another antivirus is in charge, the
  download says "Not scanned: Microsoft Defender is turned off" (and "Scan did not finish" for a failed scan) instead of
  saying nothing.
- Moving bookmarks with the Bookmarks page's **Move** button no longer changes the folder the star saves to next.
- **Bookmark all tabs** (Ctrl+Shift+D) adds to today's "Tabs <date>" folder if it already exists instead of making a
  second one with the same name.

## [1.7.3] — 2026-10-16

### Added
- **Choose the folder when you bookmark.** The star (or Ctrl+D) now bookmarks the page and opens a small
  popup under the star, as in Chrome: the **name**, the **folder** (your recent folders, *Bookmarks bar*,
  *Other bookmarks* and *Choose another folder…*), **Done** and **Remove**. *Choose another folder…* shows
  the whole folder tree and lets you make a new folder in it. The folder you pick is remembered, so the
  next bookmark goes there. Press the star on a page that is already bookmarked to edit or remove it
  (before, it removed it at once).
- **Check boxes on the Bookmarks page.** Tick bookmarks and folders (a folder's box takes everything inside
  it; Shift+click ticks a range), then **Move** them to a folder, **Delete** them, **Open in tabs** or
  **Open private**. **Select all**, **Select none** and **Invert selection** work on everything, or on the
  search results only when you have searched. Deleting or opening many asks first.

## [1.7.2] — 2026-10-15

### Security
- **Browser engine updated to Electron 44.7.2** (Chromium 152.0.7977.149, from 44.7.0), which carries the
  latest Chromium security fixes backported by the Electron team. No changes to how NovaDM works.

## [1.7.1] — 2026-10-15

### Fixed
- **Keyboard shortcuts sometimes did nothing.** Ctrl+Tab, Ctrl+W, Ctrl+N, Ctrl+J and the others worked
  once and then stopped until you clicked somewhere, or worked only after several tries. Cause: when you
  switched tabs, closed a tab or opened one in the background, the page you left was hidden while it still
  had the keyboard, so nothing was listening for the next shortcut. Now the keyboard goes straight back to
  the page you are on (or the open panel or find bar) after each of these, when you come back to the
  window, and on a short check in between. In a test, Ctrl+Tab pressed 12 times in a row worked once
  before and 12 times now.

## [1.7.0] — 2026-10-15

### Added
- **Import bookmarks straight from your other browsers.** *Bookmarks → Import…* lists Chrome, Edge,
  Brave, Vivaldi and Firefox found on this PC (each profile); pick one and its bookmarks come in with
  their folders. NovaDM reads a copy of the browser's own file on this PC; nothing is sent anywhere,
  and cookies or saved passwords are not touched. Firefox is read while it is open too. *From a file…*
  still takes the HTML export of any browser, or a Chrome-style bookmarks file. Bookmarks already here
  are skipped, and a folder with the same name is merged, so importing twice adds nothing.
- **Folders inside folders**, and two parts like other browsers: the **Bookmarks bar** and **Other
  bookmarks** (a button at the right end of the bar). Folders open as menus with sub-folders; right-click
  a folder for *Open all in new tabs*.
- **Drag to rearrange.** On the bar, drag a bookmark or folder to reorder it, onto a folder to put it
  inside, or onto *Other bookmarks*; the Bookmarks page does the same, with a *New folder* button.
- **Export for other browsers** keeps the whole tree and both parts; Chrome, Edge, Brave and Firefox
  all import the file.

### Changed
- Your bookmarks are converted automatically the first time 1.7.0 starts: plain bookmarks stay on the
  bar, and each old folder becomes a folder on the bar. A copy of the old file is kept as
  `bookmarks.v1.json` in NovaDM's data folder. (1.6 and older cannot read the new file; use the copy to
  go back.)
- *Bookmark all tabs* (Ctrl+Shift+D) now makes a real folder on the bar, named with the date.

## [1.6.1] — 2026-10-15

### Fixed
- **Fullscreen is now really full.** A page's own fullscreen button (a video player, for example)
  made the video fill only the page area, with NovaDM's tab strip and address bar still on screen.
  Now the window goes fullscreen, the toolbar hides, and the page gets the whole screen. Esc or the
  player's button brings everything back, and so does switching to another tab or closing the tab.
  Each window is handled on its own.

### Changed
- **Less memory at start.** The find bar's page process (about 25 MB for every window) now starts the
  first time you press Ctrl+F instead of when the window opens.

## [1.6.0] — 2026-10-12

### Added
- **Several windows.** **Ctrl+N** (and the menu's *New window*) opens a new window; **Ctrl+T** is
  still a new tab. Each window has its own tabs, tab groups, find bar and panels.
- **Drag a tab out of the tab strip** to put it in a new window where you drop it; drop a tab on
  another window's tab strip to move it there (into the group it lands on). The page stays loaded:
  nothing is reloaded or lost. Right-click a tab → *Move tab to new window* / *Move tab to another
  window*.
- **Tear off a tab group:** drag a group by its name out of the strip (or right-click it → *Move
  group to new window*), and the whole group, with its name and colour, becomes a new window; drop
  it on another window's strip to move it there.
- **Closing a window** closes its tabs, and **Ctrl+Shift+T** brings the whole window back. Closing
  the last tab of a window closes it (except the last window, as before).
- **Every window comes back** with "Open the tabs from last time": its tabs, groups, pinned tabs,
  and its place and size on screen (if that screen is still there). A session saved by 1.5 opens as
  one window, and 1.5 can still read the main window of a 1.6 session.

### Changed
- **Ctrl+N opens a new window** (it opened a tab), as in Chrome, Edge and Brave.
- NovaDM's own pages (Downloads, Settings, History…) open in the window you're using.
## [1.5.3] — 2026-10-12

### Added
- **Memory overload protection.** When Windows runs short of memory (under 10 % free), or NovaDM itself
  uses over 40 % of it, background tabs are unloaded at once, the longest unused first, a few at a
  time, like Chrome's Memory Saver. The tab you're on, tabs playing sound, tabs still loading and tabs
  marked to stay loaded are kept; unloaded tabs load again when you open them. Settings → *Unload tabs
  when memory is low* (on).
- **Known security problems in add-ons.** *Check for updates* (Settings → About) also looks up the
  installed and the newest version of yt-dlp and Electron (OSV.dev) and of FFmpeg and aria2 (the US
  National Vulnerability Database), and shows the advisories with their severity, and whether updating
  fixes them. Only the program name and version number are sent, and only when you press the button.

### Fixed
- Caches kept for the whole session no longer grow without end (leaked-password check results, sites
  that only work over HTTP, sites refused for direct downloads: 1,000 each), and a NovaDM page's
  colour styles are forgotten when it closes.
- Leftovers are cleaned up: NovaDM's temp folders from an interrupted add-on install or yt-dlp run and
  Chromium's half-written `.tmp` files (older than a day), a saved file's unused `.tmp` copy, and
  `.faststart.part` from a video rewrite cut short by closing NovaDM.

## [1.5.2] — 2026-10-11

### Fixed
- **History, open tabs and other saved data were lost after closing NovaDM on some PCs.** Windows
  sometimes refuses, for a moment, to replace a saved file (`EPERM`, usually an antivirus or the search
  indexer looking at it); NovaDM then left the new data in `history.json.tmp` and started empty the next
  time. A refused save is now retried and, if still refused, written in place; and data left in a
  `.tmp` file by an earlier refusal is read back at start-up, so history lost this way comes back.
  Applies to every saved file: history, open tabs, bookmarks, settings and the downloads list.
- **An extension's own pages open.** `chrome-extension://…` addresses (options pages, welcome pages,
  the Options item on an extension's toolbar button) were turned into `https://chrome-extension//…`
  and showed "Can't find chrome-extension".

### Added
- **Options** button for each extension in Settings → Extensions (when it has an options page).
- Extensions that block with Chrome's `declarativeNetRequest` (uBlock Origin Lite, AdGuard and other
  Manifest V3 blockers) are marked in the install dialog and in Settings: NovaDM can't run that API,
  so they load but block nothing; NovaDM's own ad blocker does that job.

## [1.5.1] — 2026-10-11

### Changed
- **Certificate warnings work like Chrome's.** A site whose certificate isn't trusted (a router or
  other device on your network, for example) shows "Your connection is not private" with **Back to
  safety**, and **Advanced** → *Proceed to … (unsafe)*. Proceeding trusts that site with that exact
  certificate until NovaDM closes; the address bar shows no lock there, a different certificate warns
  again, and private windows decide separately. The warning explains the problem (untrusted issuer,
  certificate of another site — with the Secure DNS tip —, expired or not yet valid).

### Security
- Links opened from NovaDM's own toolbar go to the default program only when they are web or mail
  links (`http`, `https`, `mailto`); other kinds of address can start programs. Found by the new
  scanners; low risk, since the toolbar shows only NovaDM's own content.
- Download and media ids come from `crypto` instead of `Math.random` (they were never secret).
- New: `SECURITY.md` (how to report a problem privately) and free security scanners on every change
  (Electronegativity, Semgrep, OSV-Scanner, OpenSSF Scorecard); results in the Security tab.

## [1.5.0] — 2026-10-11

### Added
- **Tab groups**, as in Chrome and Brave. Right-click a tab → *Add tab to new group*, then type its
  name. A group has a coloured chip in the tab strip and a coloured line under its tabs.
  - Click the chip to fold the group into it (and again to open it); right-click the chip to
    rename it, choose one of 9 colours, open a new tab in it, ungroup it or close it.
  - Links opened from a grouped tab join its group.
  - Opening a tab of a folded group (Ctrl+Tab, tab search, …) unfolds it; folding the group of the
    tab you're on moves you to a tab outside it.
  - Groups, their names, colours and folding come back with "Open the tabs from last time".
    Private windows have groups too (not kept, like everything private).
- **Drag and drop in the tab strip:** drag a tab to reorder it; dropping it on a grouped tab or on
  a group's chip puts it in that group, dropping it elsewhere takes it out.
- **Drag a whole group** by its chip: it moves with all its tabs, and never splits another group.
- **Keyboard shortcuts for groups** (also listed with Ctrl+/ and shown in the tab menus):
  Ctrl+Shift+K adds the tab to a new group, Ctrl+Shift+U takes it out, Ctrl+Shift+L folds or unfolds
  its group. Ctrl+Shift+PgUp / PgDn move the tab left / right as in Chrome: at a group's edge the tab
  first leaves or enters the group, and a folded group is jumped over. Ctrl+Tab skips folded tabs.
- **Pinned tabs:** right-click → *Pin*. Pinned tabs show only their icon, stay on the left and come
  back on start.
- **Tab menu** (right-click a tab): New tab to the right, Add to group / Remove from group, Reload,
  Duplicate, Pin / Unpin, Mute / Unmute tab (a muted tab shows a speaker icon), Close, Close other
  tabs, Close tabs to the right (pinned tabs stay), Reopen closed tab.

### Improved
- A tab whose site icon doesn't load shows the globe icon instead of nothing.

## [1.4.5] — 2026-10-11

### Added
- **Check for updates also checks the add-ons and Electron** (Settings → About): the installed and
  the newest version of yt-dlp, FFmpeg, aria2 and the Electron NovaDM is built on.
  - yt-dlp and FFmpeg get an **Update** button (the same checksum-verified install as before).
  - A warning shows when an update may not work with NovaDM: an FFmpeg major version newer than the
    one NovaDM is tested with (9) needs **Update anyway** and a confirmation, and installing FFmpeg
    now takes the newest build of the tested version.
  - aria2 is only reported: NovaDM installs the aria2 version it has checked, since aria2 publishes
    no checksums. Electron is part of NovaDM and comes with NovaDM updates; a warning shows when
    this NovaDM's Electron no longer gets security fixes.
  - Copies you chose with "Use my own…" are only reported, never replaced.
- **Update preview:** when a new NovaDM is found, Settings → About shows what's new in every
  version since yours, before it installs. The update notice on the menu has a **What's new** button.
- **Subtitles with yt-dlp videos:** the yt-dlp choices include the site's subtitles (English first,
  up to 6) and the automatic captions in the video's language, saved as WebVTT files named like the
  video (`Title.en.vtt`) in the video folder, so players load them with it.

### Improved
- **The menu has icons**, is grouped like Chrome's and Brave's, and shows each item's shortcut.
- **Shields is now called Guard** (toolbar button, panel and settings): NovaDM's own name for its
  ad, tracker and fingerprinting protection.

### Documentation and licensing
- The installed app includes NovaDM's license (`LICENSE.NovaDM.txt` next to `NovaDM.exe`), beside
  Electron's and Chromium's.
- README: a "Use responsibly" section (download what you have the right to keep, follow each
  site's terms, no copy-protection breaking), and the privacy section lists every connection
  NovaDM makes by itself, including the 1.4.5 update checks and yt-dlp on YouTube.
- The video-detection notes describe only what users see in other download managers, not how
  they work inside.

## [1.4.4] — 2026-10-11

### Fixed
- **Downloaded videos still showed 13:15:21 in Windows players.** The video itself was right; the
  MP4 header said "length unknown" (the converter writes 0xFFFFFFFF, which players at 90 kHz show
  as 13:15:21). NovaDM now writes the real length into the header when a video download finishes,
  also after a pause and resume. Videos downloaded before 1.4.4 keep the wrong header until they
  are downloaded again.
- The Downloads list could show a finished video as "884/890 segments" although every segment was
  saved: the final count arrived after the download was marked done and was ignored.
- Starting with tabs restored but not loaded yet logged "extensions init failed" and skipped
  registering the remaining tabs with Chrome extensions.
- A harmless "possible memory leak" warning from the toolbar no longer fills problem reports.

### Improved
- **Downloaded videos start at once and jump without delay**, also in Windows' own players (some
  showed a black screen for about 20 seconds). With FFmpeg installed (Settings → Add-ons), a
  finished video download that was saved as fragments (HLS, DASH, joined picture and sound) is
  rewritten as a normal MP4 with its index at the start: nothing is re-encoded, it takes a few
  seconds per GB, and the Downloads list shows "Optimizing for playback…" meanwhile. If FFmpeg
  isn't installed or the rewrite fails, the video stays as it was and still plays.

## [1.4.3] — 2026-10-11

### Fixed
- **Downloaded videos showed the wrong length** (for example 13:15:21 for a 2:28:16 video) and
  seeking jumped around, on streams whose segments each restart their clock. NovaDM now places
  every segment right after the one before it, so the saved MP4 is as long as the video. Streams
  with a continuous clock are converted exactly as before.

### Added
- **About NovaDM** on the menu (it shows the version) and at the end of Settings: the installed
  version, the install type (installed / portable), the Electron and Chromium versions, the update
  status, **Check for updates** (works even with the daily check off), **Restart to update** when a
  new version is ready, and a link to what's new.
- **yt-dlp by itself on YouTube:** when yt-dlp is installed and you open a YouTube video, NovaDM
  asks it in the background (once per video), so the download choices are already in the media
  panel, with no need to click "Find with yt-dlp". Off in Settings → Add-ons. Without yt-dlp nothing
  changes.

## [1.4.2] — 2026-10-11

### Fixed
- **Video downloads came out blank, partly playable or without sound** on sites that store their
  stream on free image hosting: each segment starts with a small fake picture (PNG / JPEG / GIF /
  BMP / WebP header) in front of the real video. NovaDM now drops that header, like players do
  (and like 1DM); a stream downloaded this way is byte-for-byte the same as one without the
  disguise. Only segments that start with a picture header *and* contain video are changed.
- **Ctrl+click and middle-click** open the link in a new tab **behind** the current one, as in
  Chrome (they switched to the new tab: the Chrome-extension support marked every new tab as the
  active one). **Ctrl+Shift+click** opens it in front.

### Improved
- **Report a problem** now also lists: crashes in NovaDM's core, NovaDM pages or websites that
  failed to load (site and error code only), how each recent video download was handled (stream
  format, disguised segments), the last 10 downloads, windows and tabs, the install type and the
  update status. Personal data is still removed.

## [1.4.1] — 2026-10-11

### Fixed
- **The installed NovaDM showed an empty black toolbar and a white page** (1.3.0–1.4.0 installer
  and portable builds; running from source was fine). A security switch added in 1.3.0
  (`GrantFileProtocolExtraPrivileges` off) stopped NovaDM's own pages (toolbar, panels, new tab,
  find bar) from loading out of the app package. It is back to Electron's default. Installed 1.4.0
  updates itself to 1.4.1 when NovaDM closes; 1.3.x needs the new installer once.
- The release checks (`tools/check-build-security.js`) now also start the built app and fail if
  any of NovaDM's own pages doesn't load; the check fails on the 1.4.0 build and passes on 1.4.1.

### Security
- With that switch at its default, a local HTML file you open yourself (Ctrl+O) gets Electron's
  usual extra file access; web pages are not affected. Planned: serve NovaDM's pages from their own
  `app://` address so the switch can be turned off again.

## [1.4.0] — 2026-10-10

### New look
- **Redesigned interface** ("Bolder"), based on research of godly.design, transitions.dev and
  deck.gallery: a near-black background (and a matching light theme), pill-shaped tabs and
  controls, an address bar with a soft focus ring, rounded panels with hairline borders, and page
  titles in a serif display font. The new tab page shows a large clock and a greeting.
- **Motion**: panels and the find bar fade in with a short lift (150 ms), badges pop in, hovers
  ease in (80 ms). Only opacity and position animate; Windows' "reduce motion" setting turns it
  off. Your accent colour and theme choice are kept.
- Measured before / after (3 runs each, `tools/selftest-uiperf.js`): panel open 26 ms → 26 ms
  (median); 60 fps with no dropped frames while switching tabs and opening panels, before and
  after; toolbar and panel memory 186 → 189 MB; idle CPU 0.01 % → 0.01 %.

### Added
- **Private windows**, like Chrome, Edge and Brave: Ctrl+Shift+N (or the menu) opens a separate
  private window instead of a private tab in the normal one. It has its own purple colourway, a
  "Private" badge in the toolbar, and its own icon on the window and taskbar (the NovaDM arrow on
  purple with a glasses badge), so it can't be mistaken for a normal window. Its new tab page says
  what is and isn't kept. Links and new tabs from a private tab stay in it. Closing the private
  window (or its last tab) deletes its cookies, site data, cache and sign-ins; the normal window and
  the tabs it restores next time are untouched. Closing the main window keeps a private window
  open (as in Chrome); opening a normal page from it brings a normal window back. Each window has
  its own find bar. Tested in `tools/selftest-private.js`.
- **Automatic updates**, like Chrome and Brave (installed NovaDM): once a day NovaDM asks GitHub
  for the newest release, downloads it in the background and checks it against the SHA-512 in the
  release's `latest.yml`; a file that doesn't match is refused. Then a green **Update** button
  appears next to the menu: click it to restart into the new version (tabs come back), or it
  installs the next time NovaDM closes. Shortcuts and settings are kept. The portable version
  can't replace itself, so it shows *Download…* instead. Settings → Privacy can turn the check off.
  From 1.3.x, install 1.4.0 once by hand; later versions arrive by themselves.
- **Deceptive-site warning**: pages on the Phishing URL Blocklist (OpenPhish, PhishTank) or
  uBlock's Badware risks list are stopped with a warning (*Go back* / *Continue anyway*), whatever
  the Shields setting. The lists are downloaded once a day and checked on this PC; the sites you
  visit are never sent anywhere. Cost: about 6 MB of memory and 0.2 ms per page load.
- **Report a problem** (menu): saves a text file with what's needed to find a bug (versions,
  add-ons, settings, download errors, the last 500 warnings, errors and crashes) and opens it so
  you can read it before sending it. Personal data is removed: web addresses keep only the site;
  user folders, file names, user and PC names, e-mail addresses and tokens are replaced; settings
  that can hold personal data only say whether they are set. Nothing is sent automatically.
- **Warning on the menu button** while an add-on (yt-dlp, FFmpeg, aria2) isn't installed. The menu
  says what each one is for, with *Install…* and *Don't remind me*.
- **Tab search** (Ctrl+Shift+A): find an open tab by title or address.
- **Tab to search:** type a site's name in the address bar (youtube, yt, wiki, github, maps, …),
  press Tab, and what you type next is searched on that site. Backspace leaves.
- New tabs put the cursor in the address bar instead of the page's search box.

### Fixed
- **Chrome Web Store:** the "Switch to Chrome?" popup and banner no longer appear; the *Add to
  NovaDM* button always worked (an old self-test looked for "Add to Chrome" and missed it).
- **Ctrl+Shift+J** opens DevTools on the Console and **Ctrl+Shift+C** starts the element picker,
  as in Chrome (both only opened DevTools before).

### Security
- **AI penetration test in the pipeline**: [Strix](https://github.com/usestrix/strix) 1.6.2 runs on
  GitHub when a version tag is pushed and on demand, with a spending cap per run; its report is kept
  with the run. It needs the repository secret `LLM_API_KEY` (an Anthropic key) and skips without it.
- **WebRTC with a proxy**: while any proxy is in use (NovaDM's or Windows'), WebRTC may only go
  through it, so video calls and scripts can't reveal your real address. Calls may not connect
  through a proxy that can't carry them.
- **Embedded frames are protected too**: fingerprinting protection and the leaked-password check
  now also run inside frames embedded from other sites (sign-in boxes, ads, trackers). Before,
  only the page itself was covered.
- **aria2 download pinned**: the add-on's download must match a fixed SHA-256 (the same as Scoop's
  manifest), or nothing is installed. yt-dlp and FFmpeg were already checked against their
  published checksums.
- **Sandboxed panels**: the menu, prompts and find bar now run in Chromium's sandbox. The toolbar
  is not sandboxed yet (its extension buttons need a preload that can't run sandboxed).
- The channel used by NovaDM's toolbar and panels now answers only NovaDM's own pages. Before, it
  relied on no web page ever getting its preload.
- Code scanning (CodeQL) findings in NovaDM's own code: resuming a video download checks and cuts
  its part file through one open file (no race); a server's wait time is capped where the timer
  starts too (2 minutes); a server's header names can't reach JavaScript's object prototype; the
  checksum status text is made plain by the browser before it is shown. Downloading `http://`
  links you give NovaDM, and your own DNS / webhook settings, are by design and marked so.
- Code scanning (CodeQL) findings: screenshots of the developer test hook are written into the
  test profile instead of the shared temp folder; the breach check's SHA-1 is required by Have I
  Been Pwned's protocol (never stored) and marked as a false positive; test-only folders are no
  longer scanned.

## [1.3.1] — 2026-10-10

### Security
- The zip reader that unpacks add-ons from the Chrome Web Store (adm-zip, used by
  electron-chrome-web-store) is updated to 0.6.1. Older versions had 8 known problems (5 high),
  including a zip that could fill memory and crash NovaDM, and extraction that could follow links
  and overwrite other files. Found by the new dependency audit.

### Added
- **Production pipeline** (`docs/pipeline.md`): every change goes through intake and sizing,
  brainstorm, plan, build, test, patch, security test, security patch, release and maintenance,
  with a gate at each stage.
- GitHub checks on every push and pull request: unit tests, dependency audit, privacy check,
  CodeQL code scanning (also weekly), and Dependabot update requests. A version tag builds both
  exes on GitHub, re-runs the build security checks and drafts the release.
- `tools/check-private.js`: checks files, commits, tags and the built app for personal data.

## [1.3.0] — 2026-10-10

### Added
- **Leaked-password warning.** When you sign in, NovaDM checks the password against Have I Been
  Pwned's breached-password list and warns if it was found. Only the first 5 characters of the
  password's SHA-1 hash are sent (k-anonymity), with padding and no cookies. Settings → Privacy →
  "Warn about leaked passwords".
- **Insecure sign-in warning** when a password is sent over plain `http://`.
- `docs/security.md`: every protection, its test and its limits.
- `tools/check-build-security.js`: checks the built app (fuses, code-injection attempts, tampered
  app, encrypted cookies).

### Security
- Cookies are now encrypted on disk (Windows DPAPI). Before this they were stored in plain text.
  Existing cookies are kept.
- The app can no longer be used to run other code: Node.js mode, `NODE_OPTIONS` and `--inspect`
  are off, the app code is integrity-checked and only loaded from its own archive.
- Test hooks (`NOVADM_SELFTEST`, `NOVADM_SHOT`) only work when run from source.

### License
- NovaDM is licensed under the GNU GPL, version 3 or later (`LICENSE`). Before this it had no
  license. GPL-3.0 is required by electron-chrome-extensions, which NovaDM uses under its GPL-3.0
  option.

## [1.2.3] — 2026-10-09

### Fixed
- **Cloudflare "Verify you are human" pages looping.** Two causes:
  - The User-Agent *header* of page requests still said `NovaDM/… Electron/…`, while scripts saw a
    plain Chrome name (a 0.1 bug: only the scripts' name was cleaned). Every request now has the
    plain Chrome name.
  - Standard fingerprinting protection changed the CPU count, memory and screen size that pages
    see, but background scripts (workers) still saw the real ones, and the changed values were
    detectable. Bot checks treat that as a sign of automation. Standard now only adds noise to
    canvas and audio read-outs (like Brave). The fixed values, the hidden device APIs and the WebGL
    name moved to Strict, which is allowed to break such checks.
  - Cloudflare, hCaptcha and reCAPTCHA check frames get no fingerprinting changes.
  - If a site still loops, turn "Tor-style protection" off for it in the shield panel.

### Notes
- **Windows Firewall question on first use:** it appears when a page uses WebRTC (video calls,
  and many tracking and bot-check scripts), because Chromium then opens a UDP port on the network.
  NovaDM itself opens no ports (the local API listens on this PC only, and is off by default).
  Choosing "Cancel" / blocking is fine: calls still work, through outgoing connections.

### Tests
- 127 unit tests. In-app: the request header and page agree on the browser name; page and worker see
  the same CPU and memory with Standard; Strict still applies the fixed values. Self-tests for
  per-site browser names, downloads, transport, pop-ups and 1.2 pass.

### Not verified here
- No real Cloudflare challenge page was loaded in the tests. Please try the site that looped.

## [1.2.2] — 2026-10-09

### Added
- **Search in Settings**: a search box at the top filters the settings by their name, help text and
  the choices in their lists (e.g. "cloudflare" finds Secure DNS); a section name shows the whole
  section.
- **Add-ons section**: aria2, FFmpeg and yt-dlp are together under "Add-ons (installed
  separately)", with a note that they are separate programs NovaDM only downloads when you click
  Install. Each one that isn't installed says what doesn't work without it (⚠ in orange). Torrents
  point to the aria2 add-on.
- **Installer: shortcuts page.** Tick "Create a desktop shortcut" and/or "Add NovaDM to the Start
  menu" (both ticked by default). Updates keep the shortcuts you have; silent installs (`/S`)
  create both.

### Fixed
- After installing an add-on, Settings kept showing "Installing…" (with a Remove button) until the
  page was opened again: the status read right after the install still said "installing".

### Tests
- 127 unit tests pass. In-app check of the Settings page: the three "not installed" warnings,
  searches for "proxy", "cloudflare", "torrent", a word that matches nothing ("No settings match")
  and an empty search (all 64 settings back).

### Not verified here
- The installer was built (the shortcuts page compiles), but not run on this PC, since installing
  would create shortcuts and an uninstall entry on the real system.

## [1.2.1] — 2026-10-09

Code review and clean-up: 328 lines removed, 68 added, no feature changed.

### Fixed
- **Fingerprinting noise (Standard) sometimes did nothing.** About half of NovaDM starts left
  canvas exports unchanged, so a site could still read the real canvas fingerprint. Two causes,
  depending on the random per-start key: noise of 0 was possible, and noise written into transparent
  pixels was lost (canvases store premultiplied alpha). The changed pixels now always change. Found
  when the 1.2 self-test failed after the clean-up; the self-test now passes 5 runs out of 5.

### Removed (unused)
- 11 IPC methods nothing called: `window.isMaximized`, `nav.stop`, `media.state`, `popup.setMode`,
  `settings.set`, `settings.setProxyPassword`, `settings.chooseDownloadDir`, `clipboard.read`,
  `util.copy`, `bookmarks.move`, `tabs.unload`. The Settings page uses its own bridge for these.
- The `askBeforeExternalApps` setting (never read: NovaDM always asks), the unused bookmark
  reordering, an unused MP4 constant, and the "window-state" event that the toolbar ignored.
- Old one-off scripts from 0.1: `tools/try-download.js`, `try-resume.js` (covered by the unit tests),
  `check-electron.js`, `check-headers.js` (covered by the transport and phase 2 self-tests).
- Unused imports.

### Changed
- `main.js` and `ipc.js` load their modules once at the top instead of in about 30 places.
- The live-recording progress in the merge engine is shared with the normal progress.

### Tests
- 127 unit tests pass. All in-app self-tests pass (phases 2–7, downloads, transport, menu, pop-ups,
  speed, live DASH, 1.0 and 1.2 with restarts).

## [1.2.0] — 2026-10-09

Brave's keyboard shortcuts and Tor-style protections for normal tabs. Private browsing in Tor
Browser (`docs/v1.2-plan.md` §1) is on hold.

### Added
- **Keyboard shortcuts** (Brave / Chrome set; Ctrl+/ shows the list):
  - Ctrl+Shift+T reopens the last closed tab, back where it was.
  - Ctrl+N opens a new tab and Ctrl+Shift+N a private tab. Ctrl+Shift+W closes the window.
  - Ctrl+1…8 / Ctrl+9, Ctrl+PgUp / PgDn switch tabs.
  - Alt+D, F6, Ctrl+K and Ctrl+E go to the address bar. There, Ctrl+Enter adds www. and .com and
    Alt+Enter opens in a new tab.
  - Shift+F5 / Ctrl+Shift+R reload without cache. Esc stops loading. Alt+Home goes home. F11 is
    full screen.
  - Ctrl+P prints, Ctrl+S saves the page through NovaDM's downloader, Ctrl+O opens a file.
  - Ctrl+Shift+D bookmarks all tabs. Ctrl+Shift+Delete clears browsing data.
  - F12 / Ctrl+Shift+I / J / C open developer tools. Ctrl+U shows the page source.
  - Shift+Esc opens a task manager: memory per tab, and unloading background tabs.
  - Alt+F / F10 open the menu. Ctrl+wheel zooms. **Alt+click** downloads a link with NovaDM.
  - All of them also work while the toolbar has the keyboard (one shared list, `shortcuts.js`).
- **Fingerprinting protection** (Settings → Privacy, on by default):
  - Standard, like Brave: canvas, WebGL and audio read-outs get tiny noise that differs per site and
    per NovaDM start. CPU count, memory and screen size read the same for everyone. The battery,
    USB, HID, serial, Bluetooth and network-information APIs are gone.
  - Strict, like Tor Browser: canvas read-outs come back blank, WebGL is off and audio read-outs are
    silent.
- **WebRTC** no longer reveals local network addresses (calls still work).
- **Security level** (Tor Browser's levels):
  - Safer: no JIT compiler (applies after a restart), JavaScript off on http:// sites, no web fonts,
    audio and video play only when clicked, strict fingerprinting.
  - Safest: JavaScript off everywhere.
- **Shields panel: "Tor-style protection"** on/off per site, for a site that breaks. The page
  reloads. The JIT part of Safer can't be turned off per site.

### Changed
- The toolbar's own key handling was replaced by the shared shortcut list. Ctrl+Shift+R now
  reloads without the cache (it did a normal reload).

### Cost (measured in the 1.2 plan, offline test pages)
- Standard fingerprinting: +13 ms on a page that fingerprints (25 → 42 ms for the fingerprinting
  script). The page itself is unchanged within noise.
- Strict: 17 ms faster on such a page. Same values for everyone: no measurable cost.
- Safer:
  - JIT off: about 2× script time (app work 71 → 162 ms, news page 238 → 549 ms). WebAssembly is off.
  - Click-to-play: a video page 255 → 95 ms load and 156 → 30 ms CPU.
- Safest: JavaScript off, 238 → 196 ms load (most sites break).

### Tests
- 127 unit tests (new: the shortcut list incl. keys that must stay with the page, protection
  levels and per-site off, and a syntax check of every UI and preload script: a broken UI script
  only showed up as a blank panel in the running app).
- In-app self-test `tools/selftest-v12.js`, two runs:
  - **Fingerprinting:** noise the same within a site, different across sites and from the real
    values; same-for-everyone values; Strict blocks WebGL and canvas; the per-site switch gives the
    real values back.
  - **Levels:** Safer (no scripts on http, no fonts, no autoplay); Safest (no scripts).
  - **Shortcuts:** Ctrl+Shift+T, Ctrl+1, Ctrl+U, F12, Ctrl+Shift+D, Ctrl+T from the toolbar;
    Alt+click download.
  - **After a restart with Safer:** the JIT compiler is off.

### Not verified here
- Printing and full screen were not exercised by a test (they open the system print dialog and
  change the window).

## [1.1.0] — 2026-10-09

Speed, in the way Brave gets it (less work per page; same Chromium engine underneath), reader view,
and live DASH recording.

### Added
- **Live DASH recording** (the last open item of the video roadmap): live MPEG-DASH streams are
  recorded like live HLS: "Record" in the media panel, "● Recording" with the recorded time in
  Downloads, Stop finishes the file. Works with numbered segments (timed from the stream's start
  time) and with segment timelines; the recording starts a few seconds before the live edge on
  picture and sound alike. The file is finished when you press Stop, when the broadcast ends (the
  manifest turns static or a new programme period starts), or when nothing new arrives for a
  while. Separate picture and sound are joined into one MP4 without FFmpeg.
- **Skip tracking redirects**: links through google.com/url, l.facebook.com, youtube.com/redirect,
  Bing, DuckDuckGo, LinkedIn, Reddit, Steam, VK and others go straight to the page; the tracker is
  never contacted.
- **Remove tracking codes from addresses**: fbclid, gclid, msclkid and ~30 similar click
  identifiers (campaign names like utm_* are kept).
- **Open the original page instead of AMP**: Google AMP addresses and AMP pages open on the
  publisher's own site; the AMP copy is left out of the back list.
- **Use HTTPS when the site supports it**: http:// links open over HTTPS; a site without working
  HTTPS opens over http again (remembered until NovaDM closes), as do sites that send visitors back
  to http, local addresses and addresses with a port.
- **Unload inactive tabs** (Settings → Tabs, after 30 minutes by default): background tabs give
  back their memory and CPU and stay in the tab strip (dimmed); clicking one brings it back with
  its back/forward list, scroll position and form values. Tabs playing sound are kept.
- **Reader view**: a book icon in the address bar on article pages (and in the menu) shows just the
  article (Mozilla Readability), with text size and serif / sans-serif choices. The site's HTML is
  cleaned (only text, pictures and links kept) and shown in a sandboxed frame without scripts.
- **Benchmark** `tools/bench-pageload.js`: an offline "fake web" (news pages loading scripts from
  the real ad and tracker domains, which do work like real ads) or your own list of pages.

### Changed
- Shields rules apply from the first page after start (before the filter lists have loaded).
- The page scan for video links runs at most every 2 s and only when the page is idle (it re-ran
  600 ms after every change, which costs CPU on busy pages).

### Measured (offline fake web, median of 3 rounds × 4 pages)
| | Load | CPU of the page | Requests |
|---|---|---|---|
| Ad blocking off | 779 ms | 1062 ms | 32 |
| Ad blocking on | 178 ms | 29 ms | 2 |
| On, without element hiding | 178 ms | 27 ms | 2 |
- Element hiding costs ~2 ms per page, so there was nothing to cut there.
- The filter engine needs ~7 µs per request (20,000 requests in 142 ms). **Decision: keep the
  Ghostery engine**; Brave's adblock-rust could not make pages noticeably faster (and needs a Rust
  build for every Electron version).
- 8 open tabs: 1240 MB of page memory; with 7 of them unloaded: 490 MB.

### Fixed
- Reader view no longer waits forever on a page that has a dialog open (gives up after 10 s).

### Tests
- 124 unit tests (new: redirect skipping incl. Bing's encoded links, tracking codes, AMP addresses,
  HTTPS upgrade with fallback, local addresses and redirect loops; live DASH segments from the
  clock and from a timeline, static timelines unchanged).
- In-app self-test `tools/selftest-speed.js`: each rule on a real navigation, HTTPS upgrade through a
  local proxy (a site without HTTPS falls back, one with HTTPS stays), a tab unloaded and brought
  back at scroll position 2000 with its back list, reader view without scripts / event handlers /
  `javascript:` links, video links still found.
- In-app self-test `tools/selftest-livedash.js`: a local live DASH server (real fragmented MP4 video
  and audio); recording, Stop, the file plays in Chromium with picture and sound; a broadcast that
  ends by itself finishes the file.
- All earlier self-tests (phase 2–7, downloads, transport, menu, pop-ups, 1.0) pass unchanged.

### Not verified here
- The speed figures come from the offline fake web, not from real sites; run the benchmark with
  `NOVADM_BENCH_URLS` for your own pages.
- Live DASH was tested against a local server, not a real broadcaster.

## [1.0.0] — 2026-10-09

Everyday browsing: the browser features still missing compared with other browsers and download managers. Plan for 1.x:
`docs/v1-plan.md`.

### Added
- **History** (Ctrl+H, `novadm://history`): pages by day, search, open, remove single pages or a
  selection. Kept 90 days. Private tabs are never recorded.
- **Clear browsing data**: history for the last hour / day / week / all time, and cookies and site
  data or cached files (all time).
- **Bookmarks**: star in the address bar (Ctrl+D), **bookmarks bar** under the toolbar (shown once
  there are bookmarks; Ctrl+Shift+B), folders as menus, a » menu for those that don't fit,
  right-click to open in a new or private tab, edit or delete. **Bookmarks page** (Ctrl+Shift+O):
  rename, change address, move to a folder, delete, and **import / export** of the HTML bookmarks
  file that Chrome, Brave, Edge and Firefox use. The site's icon is kept with the bookmark.
- **Address bar suggestions** from history and bookmarks as you type (arrow keys, Enter, click).
- **Find in page** (Ctrl+F): matches counted as you type, Enter / Shift+Enter or F3 / Ctrl+G for
  next / previous, Esc closes.
- **Restore tabs**: the tabs from last time come back (saved as you browse, so also after a crash
  or power cut). Only the tab you were on loads at start; the others load when clicked. Private
  tabs are never kept.
- **Block third-party cookies** (on by default, like Brave): sites embedded in other sites can't
  keep cookies there, through headers or scripts. Uses Chromium's own switch, so a change takes
  effect after NovaDM restarts.
- **When NovaDM closes, clear** history, cookies and site data, and/or cached files.
- **Size of NovaDM's screens** (90–150 %): toolbar, menus, find bar and NovaDM's own pages.

### Fixed
- NovaDM's own pages opened with an address query (the error page) showed a `file:` path in the
  address bar instead of nothing.

### Tests
- 119 unit tests (new: history merging, search, suggestions, clearing by time and the 90-day
  limit; bookmarks toggle / edit / move, import of a Chrome-style file with folders, export and
  re-import; saved tabs).
- In-app self-test `tools/selftest-v1.js`, two runs on one profile: history with titles and none
  from private tabs, suggestions, star → bar (toolbar 88 → 120 px), find "1 of 3" → "2 of 3",
  History page, 125 % size, third-party cookies blocked (header and `document.cookie`, against a
  local HTTPS server with a throwaway certificate given in `NOVADM_TLS_DIR`), then after a restart:
  the same tabs, only the active one loaded, history cleared on exit, bookmarks kept. The pop-up
  self-test passes on this release; the other earlier self-tests were run on the 1.1.0 code (which
  contains everything here) and pass unchanged.

## [0.8.0] — 2026-10-09

Extras (roadmap phase 7, the last phase of the plan).

### Added
- **Paste a "Copy as cURL" command** into the Downloads box (from a browser's developer tools,
  bash or Windows form): the download uses the same address, headers, cookies and referer. POST
  requests are refused with an explanation, since they can't be fetched again.
- **Export and import** (Downloads → Export / Import): the downloads list and settings in one JSON
  file. Passwords, the API key, cookies and sign-in headers are never exported; paths to programs
  on this computer (FFmpeg, aria2, yt-dlp) are left out; unfinished downloads come back paused;
  downloads already in the list are skipped.
- **Category rules** (Settings → Rules): by file type, site or text in the address, each with a
  category and optionally its own folder. The first matching rule wins; the New download dialog
  shows the folder it picks.
- **Settings for a site** (Settings → Rules): connections, a speed limit, a browser name (user
  agent) and a sign-in for one site and its subdomains. The sign-in answers the site's password
  request (Basic/Digest) in downloads and while browsing; the password is encrypted by Windows and
  never sent to NovaDM's own pages.
- **Unpack archives** after a download (Settings → After a download, or "Extract here" in the
  Downloads menu): zip, 7z, rar, tar(.gz/.bz2/.xz/.zst), cab and iso go into a folder next to
  them, with Windows' own `tar.exe` (older Windows 10 builds read fewer formats). Files Microsoft
  Defender reported are never unpacked. Optionally deletes the archive afterwards.
- **After a download: start a program** with arguments like `"{file}"` `{folder}` `{name}`
  `{url}` `{page}`. The program is started directly, never through a command shell, and `.bat` /
  `.cmd` files are refused.
- **Webhook**: a JSON note (POST) to an address of your choice when a download finishes or fails
  (name, file, size, link, page, error).
- **MCP endpoint for AI assistants** at `http://127.0.0.1:<port>/mcp`, part of the local connection
  (off by default, same key): tools to add, list, check, pause, resume and remove downloads.
- **Theme and accent colour** (Settings → Appearance): like Windows / dark / light for NovaDM and
  the pages it shows, and seven accent colours for NovaDM's own screens.
- **Keyboard shortcuts while a page has the keyboard**: Ctrl+T, Ctrl+W, Ctrl+L, Ctrl+J
  (Downloads), Ctrl+R / F5, Ctrl+Tab / Ctrl+Shift+Tab, Alt+Left / Right, and **page zoom** with
  Ctrl + plus / minus / 0 (for every page of that site).

### Changed
- Highlights in the Downloads page, media panel and toolbar follow the accent colour.

### Not done
- **Auto-update** (A18): it needs signed builds and a public place to download them from; the
  repository is private and the builds are unsigned, so updates stay manual.
- A size setting for NovaDM's own screens and more languages (rest of A18).

### Tests
- 115 unit tests (new: cURL parsing incl. the Windows `^"` form, export/import without secrets,
  category rules and site matching, program arguments without a shell, webhook, unpacking with
  `tar.exe`, MCP requests).
- In-app self-test `tools/selftest-phase7.js`: theme and accent applied, Ctrl+= / Ctrl+0 / Ctrl+T
  inside a page, a cURL command's cookie and referer reaching the server, a rule's folder, a site's
  browser name / single connection / sign-in, a zip unpacked, the program and webhook run, export
  and import, and the MCP tool list. All earlier self-tests pass unchanged.

## [0.7.0] — 2026-10-09

Other browsers and apps (roadmap phase 6).

### Added
- **Browser extension for Chrome, Edge and Brave** (folder `browser-extension`; Settings → Other
  browsers and apps → "Show the extension folder", then "Load unpacked" in the browser):
  - right-click "Download link with NovaDM" / "Download with NovaDM" on videos, sounds and images
  - optionally sends the browser's own downloads to NovaDM (file types, minimum size, sites to
    leave alone); the browser's cookies and the page go along, so sign-in downloads work. If
    NovaDM isn't running, the browser downloads the file itself as usual.
  - the toolbar button lists videos and streams (HLS, DASH, MP4…) seen on the page, with a count
- **Local connection for other apps** (off by default): a small API on 127.0.0.1 with a key
  (copy / renew in Settings). Requests from web pages and other host names are refused. Adds,
  lists, pauses, resumes and removes downloads; added links show the New download dialog unless
  the caller asks to start.
- **Command line and links**: `NovaDM.exe --add <link> [--name <file>] [--start]`, `novadm://add?url=…`
  links (always with the dialog), magnet links and `.torrent` files passed to NovaDM; a second start
  hands them to the running NovaDM. The installer registers `novadm://` and `.torrent`; Settings can
  make NovaDM the program for magnet links.
- **Site extensions**: small scripts that find a site's downloads (results in the media panel).
  Installed from a folder or a GitHub repository after showing which sites they can read; each run
  happens in a fresh sandbox without Node, cookies or network, and can only fetch from its own
  sites through NovaDM. Guide: `docs/site-extensions.md`, example in `site-extensions/example`.
- **yt-dlp add-on** (optional, Settings → Video tools): "Find with yt-dlp" in the media panel asks
  yt-dlp what a page offers and shows a short list (complete files, streams, best picture + sound,
  sound only); NovaDM's engines do the downloading, separate picture and sound are merged (without
  FFmpeg for MP4 + M4A). Installed from the official release and checked against its published
  SHA-256 list. The page's cookies go to yt-dlp in a temporary file that is deleted right after.
  Each site's own terms apply.

### Fixed
- A DASH stream given as one big file per track was read into memory in one piece. Such files are
  now split by their own index (no FFmpeg needed), or into 4 MB parts that FFmpeg joins; a server
  that ignores part requests is refused instead of being read whole.

### Tests
- 108 unit tests (new: local API incl. web-page and DNS-rebinding refusal, command line and
  novadm:// links, cookies limited to their site, the browser extension's code against the real
  API with a stand-in browser, yt-dlp choices / checksums / cookie file, site extension patterns,
  manifests, sandbox fetch rules, direct separate tracks).
- In-app self-test `tools/selftest-phase6.js`: API, links and command line, a site extension in the
  real sandbox (its own fetch() blocked, other sites refused), yt-dlp choices with the merged file
  played in Chromium with picture and sound. All earlier self-tests pass unchanged.

### Not verified here
- The extension was not loaded into a real Chrome/Edge/Brave (its code was run against the real
  API with a stand-in for the browser's extension API). yt-dlp itself was not run (stand-in).

## [0.6.0] — 2026-10-09

Torrents and magnet links (roadmap phase 5).

### Added
- **BitTorrent and magnet links** through aria2 (the engine Motrix uses), run as a hidden helper
  that listens only on this PC (random port and secret) and exits with NovaDM.
  - Magnet links clicked in pages, pasted in the Downloads box or copied anywhere (clipboard
    watcher) open the New download dialog; `.torrent` links open in NovaDM instead of being saved
    (setting); "Open torrent" on the Downloads page opens .torrent files from disk.
  - **Choose the files**: a .torrent lists its files in the dialog; for a magnet link NovaDM first
    gets the torrent's details from other computers, then asks which files to download.
  - Status in the list: getting details, peers, speed, time left; after completion **seeding**
    with upload speed and ratio until the ratio or time limit (Settings → Torrents), or until you
    choose "Stop seeding". Properties show the info hash and the chosen files.
  - DHT, peer exchange and local peer discovery; an up-to-date public tracker list
    (github.com/ngosang/trackerslist), refreshed twice a day (can be turned off); upload limit.
  - aria2 is installed on demand (Settings → Torrents, about 2.5 MB from the official release over
    HTTPS), or NovaDM uses your own aria2c.exe. Without it, a torrent download says what to install.
- Torrent file reader (bencode): name, files, size and info hash shown before downloading; magnet
  links with hex or base32 hashes.

### Not verified here
- The real aria2 program was not run while testing (downloading it was not approved). The whole
  flow was tested in the app against a stand-in that answers like aria2's JSON-RPC.
- aria2 publishes no checksums, so its install is checked only by the HTTPS download from GitHub
  until a SHA-256 from a checked copy is pinned in `src/main/torrent/aria2.js`.

### Tests
- 89 unit tests (new: torrent files and magnet links, tracker lists, the aria2 RPC client and the
  torrent flow against a stand-in aria2: details → file choice → download → seeding → limit,
  cancel, errors, wrong secret).
- In-app self-test `tools/selftest-phase5.js`: magnet link clicked in a page → dialog → file
  chooser → download → seeding → Stop seeding; a .torrent link with one file unticked; the message
  without aria2. All earlier self-tests pass unchanged.

## [0.5.0] — 2026-10-09

Video capability (roadmap phase 4).

### Added
- **DASH streams (.mpd)** are detected, their qualities listed, and downloaded: SegmentTemplate
  ($Number$, $Time$, SegmentTimeline), SegmentList, SegmentBase (with the file's index) and
  single-file representations; several periods are joined. DRM-protected and live DASH are
  refused with a clear message.
- **Picture and sound joined without FFmpeg.** DASH video + audio, and HLS streams whose sound is a
  separate rendition (#EXT-X-MEDIA), become one normal MP4 with a video and an audio track. NovaDM's
  own MP4 merger renumbers the tracks, interleaves the fragments in time order, keeps audio and
  video on one timeline, and keeps the timeline going forward across periods/discontinuities. TS
  tracks are converted per track; AES-128 HLS segments are decrypted. Pause/resume continues byte
  for byte where it stopped, even after the manifest link expired; Refresh link reads the new
  manifest and keeps the progress when it lists the same segments.
- **Live stream recording** (HLS): recording starts near the live edge, the playlist is re-read
  and new segments are added until you press Stop (or the broadcast ends). The list shows
  "● Recording · 12:34 · size"; quitting or pausing finishes the file so it stays playable.
- **FFmpeg on demand** (Settings → Video tools): one click downloads the newest stable official
  Windows build (LGPL, about 80 MB, from github.com/BtbN/FFmpeg-Builds), checks it against its
  published SHA-256 and unpacks it; or point NovaDM to your own ffmpeg.exe. It is used only for:
  - joining picture and sound that come as WebM or plain MP4 files (saved as .mkv for WebM);
    without FFmpeg such a download stops right away and says what to install
  - "Save sound only (.m4a)", "Convert sound to MP3" and "Repair video" for finished downloads,
    each shown as its own entry with progress

### Tests
- 85 unit tests (new: MP4 merger incl. absolute offsets and DRM refusal, DASH parser for every
  segment layout, merged DASH and HLS downloads incl. a byte-identical resume, live recording and
  its end, FFmpeg build choice / verified install / WebM joining).
- In-app self-test `tools/selftest-phase4.js`: pages that load a DASH manifest and an HLS master
  with separate audio are detected, downloaded and then **played in Chromium with picture and
  sound**; a live stream is recorded and stopped; FFmpeg-less behaviour. All earlier self-tests
  pass unchanged.

### Not verified here
- The real FFmpeg download (about 80 MB) was not run while testing; the installer was tested with
  a local build archive and the official checksum list's format.

## [0.4.0] — 2026-10-09

Background downloading, scheduling and safety (roadmap phase 3).

### Added
- **Tray icon and background downloading.** Closing the window while downloads run keeps NovaDM in
  the system tray (tooltip shows count and speed; menu: open, pause all, resume all, quit).
  Settings → Background → "When the window is closed": keep downloading then quit (default),
  always stay in the tray, or quit.
- **Start NovaDM with Windows** (starts in the tray). For the portable build the portable .exe
  itself is registered.
- **Only one NovaDM at a time**: starting it again brings the running window forward.
- **Keep the computer awake while downloading** (on by default).
- **Queues and schedules** (Downloads → Queues): named queues, each with its own "at once" limit
  and an optional schedule (start time, optional end time, days of the week; overnight windows
  work). Inside the window the queue's downloads run, at the end they pause and wait
  ("Scheduled · starts …"), and the next window continues them. Start/stop a queue by hand,
  choose the queue in the New download dialog, or move a download with "Move to queue".
- **When all downloads finish** (Downloads page): close NovaDM, sleep or shut down, after a 60 s
  countdown with Cancel and "Do it now". It runs once, then goes back to "do nothing".
- **Microsoft Defender scan** of finished downloads (Settings → Safety: programs and archives by
  default, all files, or off). The result shows in the list; a threat is always notified.
- **Mark of the Web**: downloaded files are marked as coming from the internet (with the page and
  file address; private tabs record only "internet"), so SmartScreen checks programs and Office
  uses Protected View, as with browser downloads.

### Changed
- The download engine stays in NovaDM's main process instead of moving to a separate process as
  the roadmap suggested: downloads must share the browser session's cookies, Secure DNS and proxy,
  which only the main process has. Background downloading comes from the tray instead.

### Notes
- Defender's command-line scanner returns the same exit code for "threat found" and "scan
  failed", so NovaDM reads its report instead; a scan that can't run shows no result rather than
  a false alarm.

### Tests
- 66 unit tests (new: schedule windows incl. overnight and days, scheduler start/stop, Defender
  report parsing, Mark of the Web).
- In-app self-test `tools/selftest-phase3.js`: schedule window start/stop/continue, queue limit,
  Mark of the Web, scan results, countdown (dry run) and cancel, tray on close, keep-awake, second
  start. All earlier self-tests pass unchanged.

## [0.3.0] — 2026-10-09

The everyday basics of a download manager (roadmap phase 2).

### Added
- **Page downloads go to NovaDM.** Files a page starts (download links, buttons, "attachment"
  answers) used to go to Chromium's own downloader; now NovaDM's engine takes them over, with the
  page as Referer and the tab's cookies. Links that can't be fetched again (`blob:`/`data:` links,
  answers to form POSTs) are still saved by the browser, into NovaDM's folders, and shown in the
  list.
- **New download dialog**: file name, size (asked from the server when unknown), folder, speed
  limit for this download, optional checksum to verify, "Add paused", and a notice when the same
  link is already in the list (with "Resume that one"). "Don't ask again" turns it off; the
  setting is "Ask before each download".
- **Copied links**: when a link to a file type on your list is copied in any app, NovaDM asks
  whether to download it (Settings → Clipboard). NovaDM's own "Copy link" actions don't trigger it.
- **Several links at once**: the Downloads page box accepts many links and batch patterns
  (`img[001-120].jpg`, `part[a-f].zip`); a pick list shows them first.
- **Notifications** when a download finishes (click opens it; programs and archives open their
  folder) or fails (click opens the Downloads page).
- **Resume unfinished downloads when NovaDM starts** (Settings → Downloads).
- **Per-download speed limit**, in the dialog and in Properties (applies immediately).
- **Checksum check** after download (MD5, SHA-1, SHA-256 or SHA-512); a mismatch is shown in the
  list and in the notification.
- **Refresh link** for downloads whose link stopped working: open the download page and start the
  download (or play the video) again — NovaDM continues the old download from the new link — or
  paste a new link. The new link must be the same file (same size); progress is kept.
- **Proxy** (Settings → Proxy): Windows settings, no proxy, a manual HTTP/HTTPS/SOCKS4/SOCKS5
  server with exceptions, or a PAC script; sign-in with a user name and a password stored
  encrypted by Windows. Used by pages and downloads.
- Downloads from private tabs use the private session's cookies and aren't saved in the list.

### Fixed
- **With a speed limit, streamed videos (HLS) could lose the end of segments** (a damaged video),
  and HTTP downloads stalled for several seconds on each connection. The stream could report
  "finished" while NovaDM was still waiting on the limiter for the last chunk. Present since 0.1.0
  whenever a speed limit was set.
- A link that expired in the middle of a download was retried forever; it now stops with "The
  download link expired" and keeps the progress for Refresh link.
- NovaDM's own connections through a proxy could hang forever when the proxy refused to tunnel;
  they now time out and fall back to the browser's connections, and plain `http://` links behind a
  proxy always use the browser's connections.
- An error box ("Cannot read properties of null (reading 'contentView')") could appear when
  quitting with extensions installed.
- Downloads added paused showed as "Queued" forever.
- The clipboard is read correctly with Electron 44 (its clipboard API is now asynchronous).

### Tests
- 56 unit tests (new: links, patterns and checksum kinds; speed-limited HTTP and HLS; a link that
  expires mid-download; proxy fallback).
- In-app self-test `tools/selftest-phase2.js` for every feature above, against local servers
  (including a proxy with sign-in).

## [0.2.0] — 2026-10-09

Faster, crash-safe downloads (roadmap phase 1), and the rename to NovaDM.

### Changed
- **Renamed from "Swoop" to NovaDM.** The app name, installer and portable file names
  (`NovaDM-Setup-<version>.exe`, `NovaDM-Portable-<version>.exe`), app ID, internal page scheme
  (`novadm://`), launcher (`Start NovaDM.cmd`) and debug variables (`NOVADM_*`) all use the new name.
- Existing Swoop profiles (settings, downloads list, extensions, cookies) are moved from
  `%APPDATA%\Swoop` to `%APPDATA%\NovaDM` on first start. If the download folder was still the
  default `Downloads\Swoop`, it changes to `Downloads\NovaDM`; a folder you chose yourself is kept.
- The repository root is now the app folder (`NovaDM/`), with `docs/`, README and changelog inside.

### Added
- **New HTTP download engine** (ideas from Motrix/aria2, Gopeed, AB Download Manager and XDM):
  - the first response is used as connection #1 (no extra probe request; one-time links work)
  - slow start: connections are added while they still make the download faster, up to the limit
  - work stealing by time left, so slow parts get help near the end, without endless re-splitting
  - 1 MB write cache per connection, file preallocated, positional writes
  - crash-safe checkpoints: data is synced to disk every 30 s or 64 MB *before* progress is saved
  - resume sends `If-Range`, so a file that changed on the server starts over instead of being
    stitched together
  - 403 on an extra connection = server connection limit (holds there); 429/503 back off with
    `Retry-After`; an expired link is reported as such; free disk space is checked before starting
- **More than 6 connections per server.** Chromium allows only 6 per server on HTTP/1.1; NovaDM now
  opens the extra connections with its own HTTP client (undici). They use the browser's cookies,
  the page's Referer and headers, Secure DNS (through the browser session), the session's proxy and
  the Windows certificate store. If a server refuses them, NovaDM switches back to the browser's
  connections for that server automatically. Measured in the app: 40 MB from a throttled local
  server took 6.2 s with 16 connections vs 9.6 s with the browser's 6.
- Setting **Connection method**: Automatic (recommended) / Browser only / Always NovaDM's own.
- **HLS (streamed video) downloads**:
  - parallel segment fetches start at 3 and double while the speed still rises (up to the
    connection setting); 429/503 make them shrink and wait
  - crash-safe checkpoints every 10 s / 32 MB (synced to disk first)
  - AES-128 keys are saved with the progress and the playlist is kept next to the download, so a
    paused stream still resumes after its playlist or key link has expired
- Properties shows how many connections a running download uses (and how many are direct).
- Quitting NovaDM pauses running downloads properly (data written, synced, progress saved) and
  remembers them for the upcoming "resume on start" option.
- `npm test` (49 unit tests), an in-app self-test for the new engine (`tools/selftest-transport.js`),
  this changelog and the README.

### Fixed
- Downloads that were queued when NovaDM closed no longer stay "queued" forever after a restart.
- Downloads paused by 0.1.0 resume with the new engine instead of starting over.
- Pausing a download while it was still connecting could leave its file open.

## [0.1.0] — 2026-10-09 (released as "Swoop")

First packaged version: `Swoop-Setup-0.1.0.exe` and `Swoop-Portable-0.1.0.exe`.

### Browser
- Brave-style tabbed browser (Electron 44) with private tabs, a new tab page and settings
- Right-click menu with "Download link with NovaDM" and download image/video/audio
- Chrome Web Store: install extensions and use them from the toolbar
- Secure DNS (DNS over HTTPS) to get past ISP DNS blocking, with a choice of providers
- Per-site permissions (camera, microphone, location, notifications)
- Friendly error pages, including certificate errors

### Ad blocker and pop-up guard
- Ghostery engine with EasyList, EasyPrivacy, uBlock Origin lists and OISD Big; per-site off switch
- Pop-up guard that asks before a pop-up opens; ad pop-ups and ad redirects are blocked
  without asking; Ask / Block / Allow modes and an allow list

### Media and grabber
- Video/audio detection (HLS, MP4/WebM, subtitles) from network traffic and the page
- Download button on playing videos, media icon in the toolbar
- DRM-protected streams are detected and labelled (no decryption)
- Content grabber for images on a page, including lazy-loaded and CSS background images

### Downloads
- Multi-part HTTP downloads (up to 32 connections) with pause, resume and retries
- HLS downloads converted to MP4 segment by segment (flat memory use), with pause and resume
  that keep the video timeline continuous
- Downloads page in the style of 1DM with categories, search, bulk actions and Properties
  (links, path, size, speed, dates, parts, MD5 / SHA-256 checksums, "Download again")
- Speed limit, maximum active downloads, category folders, names from page titles
- Windows installer (NSIS) and portable build

[Unreleased]: ../../compare/v0.7.0...HEAD
[0.7.0]: ../../compare/v0.6.0...v0.7.0
[0.6.0]: ../../compare/v0.5.0...v0.6.0
[0.5.0]: ../../compare/v0.4.0...v0.5.0
[0.4.0]: ../../compare/v0.3.0...v0.4.0
[0.3.0]: ../../compare/v0.2.0...v0.3.0
[0.2.0]: ../../compare/v0.1.0...v0.2.0
[0.1.0]: ../../releases/tag/v0.1.0
