# NovaDM privacy policy

Last changed: 27 December 2026. It covers the NovaDM app for Windows and Linux.

**In short:** NovaDM has no accounts, no telemetry and no ads of its own. The NovaDM project receives nothing about you
or what you do. What NovaDM keeps stays on your PC, and you can delete it.

## What NovaDM keeps on your PC

- Browsing: history, bookmarks, open tabs, cookies and the other data sites store, and the permissions you gave to sites.
- Downloads: the list with names, addresses and folders, and unfinished files.
- Settings, your own ad-block rules, and the passwords you saved for proxies, sites and downloads.

It is in `%APPDATA%\NovaDM` on Windows and `~/.config/NovaDM` on Linux. Cookies and saved passwords are encrypted with
the system's own protection (on Linux: when a keyring is available). Private windows leave no history and no entries in
the downloads list; their cookies, site data and sign-ins are deleted when the private window closes.

## What NovaDM connects to by itself

As with any connection, the other side sees your IP address. NovaDM adds nothing that identifies you.

| When | To | What is sent |
|---|---|---|
| Every 4 days, and at the first start | The ad-block list servers (EasyList and others through Ghostery, OISD) | Nothing but the request |
| Daily | The lists of dangerous sites (malware-filter on GitLab, uBlock Origin on GitHub) | Nothing but the request; the sites you visit are compared on your PC |
| Once a day (can be turned off) | GitHub: is there a newer NovaDM | Nothing but the request |
| When a page is opened | The Secure DNS provider you chose in Settings | The site's name, encrypted |
| When you sign in to a site (can be turned off) | Have I Been Pwned: was this password leaked | The first 5 characters of the password's hash, never the password |
| When you have extensions | Google's Chrome Web Store: extension updates | Which extensions and versions |
| Linux, when the spell checker needs a dictionary | Google's download server | The language |

## What happens only when you ask

- **Websites** you open get what every browser sends them, and have their own privacy policies.
- **Searches** go to the search engine you chose.
- **Downloads** go to the servers of the files. **Torrents** connect to trackers and other people's computers, which see
  your IP address; a public tracker list comes from GitHub (can be turned off).
- **Add-ons** (yt-dlp, FFmpeg, aria2) are downloaded from their projects on GitHub. With yt-dlp installed, opening a
  YouTube video lets yt-dlp ask YouTube about it (can be turned off). They have their own rules.
- **Check for updates** also asks GitHub about the add-ons, and OSV.dev and the US National Vulnerability Database about
  known security problems; only program names and versions are sent.
- **Check what sites see** and country profiles ask Cloudflare which address and country it sees.
- **A web address of your own** (Settings, After a download) gets the details of finished downloads, if you set one.
- **Reports** are files on your PC. Read them first; nothing is sent unless you send it.

NovaDM sells and shares nothing, because it receives nothing. The project's page and downloads are on GitHub, which has
[its own privacy statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement).

## Your control

- See, search and delete history, downloads and bookmarks on their pages. Settings, Privacy clears site data, and can do it
  each time NovaDM closes.
- Settings can export your settings and downloads to a file.
- To remove everything, uninstall NovaDM and delete the folder named above.

## Changes and questions

Changes appear here, and every earlier version stays in the
[file's history](https://github.com/AsuNnah/NovaDM/commits/main/PRIVACY.md). Questions: open an
[issue](https://github.com/AsuNnah/NovaDM/issues), without personal data, since issues are public.
