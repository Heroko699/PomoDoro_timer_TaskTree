# Pomodoro Widget

A cozy Windows desktop Pomodoro timer with 25-minute focus blocks, 5-minute
breaks, a nested task tree, and a month-scoped completion heatmap. The widget
can stay behind other windows while its tray icon carries the countdown.

The interface includes Cozy, Monochrome, and Bold themes, keyboard-friendly
task nesting, animated timer feedback, and an optional token-protected local
phone companion that works from any modern mobile browser.

## Commands

```powershell
npm install
npm run gen:assets     # regenerate icon.png / icon.ico / chime.wav
npm test               # 23 logic and integration checks
npm start              # build the renderer and run the app
npm run dev            # Vite dev server + Electron with hot renderer reload
npm run pack           # create release/win-unpacked/Pomodoro Widget.exe
npm run pack:portable  # create a shareable portable Windows .exe
```

`POMO_FAST=1` reinterprets every duration in seconds instead of minutes, which
makes timer transitions testable in under a minute. It is ignored in packaged
builds.

## Download and release build

For the source, use **Code → Download ZIP** on the repository page, or clone it
with Git. Then run `npm install` followed by `npm start` on Windows.

To create a local Windows build, run:

```powershell
npm install
npm run pack
```

Launch `release/win-unpacked/Pomodoro Widget.exe`. The `release/` directory is
ignored because packaged binaries should be attached to a versioned repository
release rather than committed to source control. The complete handoff steps are
in [`docs/download.md`](docs/download.md).

For a single portable executable, use `npm run pack:portable`. It writes a
versioned `.exe` into `release/`, ready to attach to a repository release.

## Screenshots

The checked-in gallery contains captures from the actual renderer, covering the
compact timer, expanded task tree, one-month heatmap, settings, and all three
themes. Open [`docs/screenshots.md`](docs/screenshots.md) for the full gallery.

<div align="center">
  <img src="promo/product-screens/cozy-compact-focus.png" alt="Cozy compact focus timer" width="420" />
  <img src="promo/product-screens/cozy-expanded-tasks.png" alt="Cozy expanded task tree" width="260" />
  <img src="promo/product-screens/cozy-progress-heatmap.png" alt="Cozy monthly task heatmap" width="260" />
  <img src="promo/product-screens/monochrome-expanded-tasks.png" alt="Monochrome expanded task tree" width="260" />
  <img src="promo/product-screens/bold-expanded-tasks.png" alt="Bold expanded task tree" width="260" />
  <img src="promo/product-screens/bold-settings-theme.png" alt="Bold theme settings" width="260" />
  <img src="promo/product-screens/cozy-settings-phone-sync.png" alt="Phone sync settings" width="260" />
</div>

## Architecture

All state lives in the Electron main process; the renderer is a pure function of
the snapshot pushed to it. Two channels each way keep commands and state updates
separate.

```
src/
  shared/constants.js   channel names, phases, statuses, defaults
  main/
    main.js             lifecycle, window, IPC reducer, placement
    sync.js             token-protected LAN snapshot + SSE bridge
    zorder.js           Windows bottom-of-z-order integration
    timer.js            absolute-timestamp timer state machine
    tasks.js            nested tree, rollups, session selection, repair
    store.js             atomic JSON persistence and recovery
    tray.js              tray icon with countdown digits
    notify.js            toast, chime, and pulse orchestration
  preload/preload.cjs   isolated context bridge
  renderer/             vanilla JS, compact and expanded views
  mobile/               installable browser companion served by the bridge
```

## Phone companion

Settings → *Phone sync* enables a token-protected LAN bridge on port `49321` by
default. The desktop displays a local address, a browser URL, and a pairing
token. Open the browser URL on a phone connected to the same private Wi-Fi and
enter the token. The companion is read-only and keeps its countdown anchored to
the desktop's absolute timer end time.

The bridge is off by default, has no cloud endpoint, and does not require an
account. Protocol details and troubleshooting are in
[`docs/phone-companion.md`](docs/phone-companion.md).

## Design notes

- The widget uses a normal interactive window pinned to the bottom of the z-order,
  so the task list remains clickable.
- The timer stores an absolute `endsAt` timestamp and reconciles on every tick,
  avoiding drift after sleep or dropped intervals.
- Task rollups are computed from the tree, so parent counts cannot go stale.
- Completing a task records history by local day; the Progress tab shows only the
  current calendar month.
- The app icon is committed as a real multi-size `.ico` so packaging is reliable.

## Data and auto-start

Data is stored at `%APPDATA%\pomodoro-widget\pomodoro.json`, written atomically
with a backup. Corrupt state is preserved as a timestamped recovery file.

Settings → *Start on login* is available in packaged builds. A shortcut can also
be placed in `shell:startup`.

## Not built yet

Auto-advance exists internally as a setting key but is not exposed in the UI.
Drag-and-drop tree reordering and a global summon hotkey are also outside the
current release; keyboard shortcuts are shown in the expanded task view.
