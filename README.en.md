<p align="center">
  <img src="assets/branding/png/128.png" width="96" height="96" alt="Suishi">
</p>

<h1 align="center">Suishi · 岁时</h1>

<p align="center">
  <b>Calendar + diary + to-dos + memos + timeline</b> in one app<br>
  <b>macOS · Windows · Android</b><br>
  <b>Syncs through your own WebDAV storage</b>: no server run by the author, no account to sign up for
</p>

<p align="center"><a href="#download-and-install">Download</a> · <a href="README.md">简体中文</a></p>

![The calendar on the desktop](docs/screenshots/desktop-calendar.en.png)

## What it is

Suishi is an app for keeping a record of your days. Plans go on the calendar, thoughts go into the diary and memos, things to do go into to-dos, and the timeline keeps track, on its own, of which apps you spend your time in on each device.

These usually end up in several different apps, each with its own account and its own sync. With them in one place:

- Open a day on the calendar, and its to-dos, diary entries and memos are right there.
- Sync is set up once, and the data only goes to the storage you chose.
- The desktop and the phone have the same sections and the same data.

The name is 岁时 (*suìshí*), an old Chinese way of saying the seasons and days of the year; the word already appears in the *Rites of Zhou*, written more than two thousand years ago. Books such as Zong Lin's *Jingchu Suishi Ji*, a sixth-century record of the seasonal customs of the Jingchu region, follow the year from New Year's Day to New Year's Eve; this app keeps a record of your own year, day by day.

## Download and install

Installers are on the GitHub [Releases page](https://github.com/xqkkk/Suishi/releases/latest). Pick the file for your system:

| System | File | Requires |
|---|---|---|
| Android | `Suishi-Android-0.1.0.apk` | Android 5.1 or later |
| Windows | `Suishi-Windows-0.1.0-x64.zip` | 64-bit (x64) |
| macOS | `Suishi-macOS-0.1.0-arm64.zip` | Apple silicon, macOS 13 or later |

**Android.** Download the APK and install it. The system will ask you to allow installing unknown apps; allow it.

**Windows.** Unzip into a folder of your own and run `Suishi.exe` inside it. Your data is stored in that folder, so don't put it anywhere that needs administrator rights to write to, such as Program Files. On first run Windows may say "Windows protected your PC": click "More info", then "Run anyway" (the package is not code-signed). This package is cross-packaged on a Mac and has seen less testing on real machines than the other two.

**macOS.** Unzip, drag `Suishi.app` into Applications, and open it. The app is not notarized by Apple, so the first launch is blocked: go to System Settings → Privacy & Security and click "Open Anyway". There is no prebuilt package for Intel Macs; [build from source](#building-from-source) instead.

Once it is installed:

- On a computer the app starts in Desktop mode: the window stays out of the Dock (Mac) or the taskbar (Windows), and on a Mac it also sits on the desktop, behind your other windows. To use it, click the icon in the menu bar (Mac) or the tray (Windows). If that doesn't suit you, switch to Regular window: it then shows up in the Dock or the taskbar and can be minimized, like any other app's window. You change this under Menu → Appearance → Window mode, or from the menu of the menu-bar or tray icon, and it takes effect right away. In both modes the window has no system title bar. The app starts at login by default, which you can turn off from the menu-bar or tray icon's menu.
- It works straight away, and sync is optional. To sync between devices, enter a WebDAV address, user name and password in the app's sync settings, the same on every device. The default address is Nutstore's (坚果云, a Chinese cloud drive). With Nutstore, the password has to be an app password created on its website under Account info → Security → Third-party apps (账户信息 → 安全选项 → 第三方应用管理), not your login password.

## What you can do with it

### Calendar

- A month calendar you write straight into: one cell per day for a few lines of text, a colour and some tags, so the whole month reads at a glance.
- Split it into pages, say one for plans and one for habit tracking.
- Open a day to see its to-dos, diary entries and memos together.
- Search covers everything written on any page.
- On Android there are two home-screen widgets: the month calendar and the to-do list.

### Diary

![The diary on the desktop](docs/screenshots/desktop-diary.en.png)

- Write in plain text or Markdown. Pictures go right into the text, and you can attach voice recordings, videos and other files.
- Each entry can carry a category, tags, a mood, and the weather and place at the time.
- Browse by date. "On this day" brings back what you wrote on the same date in earlier years.
- The diary can be locked. Deleted entries go to the trash, and earlier versions stay in an edit history.
- Imports backups from Day One and a few other diary apps, and exports to TXT, PDF and other formats.

### To-dos

![To-dos on the desktop](docs/screenshots/desktop-todo.en.png)

- Open and finished items are listed separately. An item can be marked urgent or important and given a due date, notes and pictures.
- An item with a date also shows up on that day in the calendar.
- Search, or show only what is urgent, important, due soon or overdue.

### Memos

![Memos on the desktop](docs/screenshots/desktop-memo.en.png)

- For things that don't belong to a particular day: quick notes, lists, reading notes, or a long piece of writing. Plain text or Markdown, with pictures.
- Organise them with categories and tags; pin, search and reorder.
- Saved as you type, with a trash and an edit history. If two devices change the same memo at the same time, both versions are kept and you pick.

### Timeline (device usage)

![The timeline on the desktop](docs/screenshots/desktop-timeline.en.png)

- Records how each device is used: on a computer, which app is in front (window titles are optional); on Android, app usage and screen-on time.
- A day is drawn as a single bar, next to a heatmap, an hourly breakdown and an app ranking. The week view shows how long you used the device each day, and whether that is more or less than the week before.
- Once synced, the records of every device can be viewed on any of them.
- It records app names, window titles and usage state only. No screenshots, no keystrokes.

### Review and the rest

- **Review** lines up your recent diary entries and calendar notes day by day, with a few counts: days with something recorded, entries written, to-dos finished.
- **Appearance**: eight themes (two of them dark), a Chinese or English interface, adjustable text size, and adjustable opacity for the desktop window.

### On the phone

![The five sections on the phone](docs/screenshots/mobile-overview.en.png)

The phone has the same sections and the same data as the desktop.

## Your data and sync

**Where the data lives.** Everything is stored on your own devices and works offline. On a Mac the data is in `~/Library/Application Support/Suishi`; on Windows it is in the folder that contains the program; on the phone it is in the app's private storage. On a computer, the icon in the menu bar or tray has a menu item that opens the data folder. Calendar, diary and to-dos are in a SQLite database; pictures, memos and usage records are ordinary files. The app can export backups.

**How sync works.** Once sync is set up (see [Download and install](#download-and-install) above), changes sync on their own; without a connection they stay on the device and go up later. Besides the default Nutstore address, any other HTTPS WebDAV service can be entered. Each device writes only its own files to the storage and merges everyone's files when reading, so no dedicated server is needed. Design notes are in [docs/](docs/) (in Chinese).

**Privacy.** There is no account system and no telemetry, and nothing is sent to the author or anyone else. Only features you turn on yourself contact a third party: recording the weather sends approximate coordinates to [Open-Meteo](https://open-meteo.com/); viewing the places from your diary on a map loads tiles from [OpenStreetMap](https://www.openstreetmap.org/); and on Android, turning a location into a place name uses the system's own service. App names and window titles recorded for the timeline stay on your devices and in your own storage.

**Two things to know.** The diary lock only locks the interface: files on the device and data uploaded to your storage are not encrypted. The timeline relies on system permissions: Accessibility on macOS to read window titles, and Usage Access on Android to record usage. Without them, everything else still works.

## Platforms and status

| Platform | Built with | Status |
|---|---|---|
| macOS | Electron | The main platform, in daily use. The prebuilt package is for Apple silicon only |
| Windows (x64) | Electron | A portable folder: unzip and run. It is cross-packaged on a Mac and has seen less testing on real machines than the other two |
| Android | Capacitor, Android 5.1 and later | Has home-screen widgets, background sync and usage recording |

- Not in any app store; installers are on the [Releases page](https://github.com/xqkkk/Suishi/releases/latest). On an Intel Mac, or if you want to change the code, [build from source](#building-from-source). There is no iOS version.
- The calendar does not connect to the system calendar, and neither the calendar nor to-dos have timed reminders.
- The interface is Chinese first, with a complete English translation. What you write yourself is never translated.
- This is a personal project. Data formats and the sync protocol are kept backward compatible where possible, but nothing is promised, so keep your own backups of anything important.
- Changes in each version are listed in [CHANGELOG.md](CHANGELOG.md) (in Chinese).

## Building from source

This is for Intel Macs, or for changing the code yourself. The scripts are in `tools/` and run on a Mac. You need Node.js, Python 3 and the Xcode Command Line Tools. They support both Apple silicon and Intel Macs, but have only been verified on Apple silicon.

Install the dependencies first: run `npm install` once in the project root and once in `mobile/`. The scripts tell you if they are missing.

| Platform | Command | Result |
|---|---|---|
| macOS | `python3 tools/build-mac.py` | `Suishi.app` |
| Windows | `python3 tools/build-windows.py` | The portable ZIP |
| Android | `python3 tools/build-android.py` | The APK |

- The cross compiler for Windows (LLVM-MinGW) is downloaded automatically and checked against its checksum; set the `CHRONICLE_WINDOWS_CXX` environment variable to use your own. The JDK and Android SDK are downloaded into `.mac-build/` on the first Android build.
- Android needs your own signing key: create a keystore and write `mobile/android/keystore.properties` following [docs/keystore.properties.example](docs/keystore.properties.example) (the script tells you if it is missing). The first successful build prints the SHA-256 of the signing certificate; put it into `certSha256` in the same file, and later builds will stop if the wrong keystore is ever used. Keep using the same keystore, or installed copies cannot be upgraded in place.
- To run the desktop app while changing code: `npm install`, then `npm start`. On a Mac, run `python3 tools/build-mac.py --native-only` once first; it only compiles the native modules the app needs, and it is quick.
- When run with `npm start`, the app writes its data into the project folder, which is why `.gitignore` is an allow-list that only lets source files through. Do not bypass it with `git add -f`. A packaged Mac app uses the standard location described above, unless there is already data next to it (for example after an `npm start` run).

Where the code is: `shared/` holds the data model, sync and interface shared by all three platforms; `main.js`, `index.html`, `scripts/` and `styles/` are the desktop app; `mobile/` is the Android app; `native/` is the native desktop layer and usage capture; `tools/` holds the build and test scripts. Code comments and design notes are mostly in Chinese.
