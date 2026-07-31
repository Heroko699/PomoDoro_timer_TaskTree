# Pomodoro Widget

A minimal Pomodoro timer that lives on the Windows desktop. 25-minute focus blocks,
5-minute breaks, and a nested task list you can multi-select into a session.

Unlike a normal floating timer, this one **sinks to the bottom of the z-order**: it
sits among your apps but always behind them, and is visible when you hit `Win+D` or
minimise everything. Because it is invisible while you actually work, the **tray icon
carries the countdown** — it renders the remaining minutes directly into the icon.

## Commands

```powershell
npm install
npm run gen:assets     # regenerate icon.png / icon.ico / chime.wav (already committed)
npm test               # 17 logic checks: task rules, timer accuracy, persistence, koffi
npm start              # build the renderer and run the app
npm run dev            # Vite dev server + Electron with hot renderer reload
npm run pack           # -> release/win-unpacked/Pomodoro Widget.exe
```

`POMO_FAST=1` reinterprets every duration in **seconds** instead of minutes, which is
what makes the alert and cycle behaviour testable in under a minute. It is ignored in
packaged builds.

## Architecture

All state lives in the **main process**; the renderer is a pure function of the
snapshot pushed to it. Two channels each way, deliberately: `pomo:cmd` in,
`pomo:state` / `pomo:alert` out.

```
src/
  shared/constants.js   channel names, phase/status enums, defaults
  main/
    main.js             lifecycle, window, IPC reducer, powerMonitor, placement
    zorder.js           koffi -> user32 SetWindowPos(HWND_BOTTOM) + watchdog
    timer.js            state machine + absolute-timestamp clock
    tasks.js            nested tree, rollups, session selection, integrity repair
    store.js            atomic JSON persistence, backup, corruption recovery
    tray.js             Tray + hand-rasterised BGRA digit icon
    notify.js           toast + chime + pulse orchestration
  preload/preload.cjs   contextBridge (CJS on purpose — ESM preload needs sandbox off)
  renderer/             vanilla JS, no framework; compact + expanded views
```

### Why these choices

- **Always-on-bottom, not wallpaper-pinned.** Parenting to `WorkerW` (the Wallpaper
  Engine trick) puts the window behind desktop icons but it then **receives no mouse
  input**, which would make the task list unclickable. The only package that forwards
  input needs a Rust toolchain. `SetWindowPos(HWND_BOTTOM)` keeps the window fully
  interactive.
- **The timer never accumulates.** It stores an absolute `endsAt` timestamp and
  reconciles on every tick, so dropped or coalesced timers cannot cause drift, and the
  common sleep case (lid closed for 3 minutes) needs no special handling at all. A
  monotonic target guards against the system clock being changed mid-session.
- **Rollups are computed, never stored.** Recomputed per snapshot in one post-order
  pass, so a parent's pomodoro count can never go stale — the classic bug in this kind
  of app.
- **The ancestor rule.** If a parent *and* one of its subtasks are both in the session,
  only the deepest node is credited. Crediting both would make the parent's rollup jump
  by two for a single pomodoro. See `creditPomodoro` in `src/main/tasks.js`.

### Gotchas worth remembering

- The app icon is committed as a real `.ico` and referenced directly, because
  electron-builder's PNG→ICO converter is a WASM tool that dies with
  `WebAssembly.Memory(): could not allocate memory` on this machine. `gen-assets.mjs`
  writes the multi-size `.ico` itself.
- `app.setAppUserModelId()` must match `build.appId` or Windows **silently drops every
  toast**. Toasts usually only appear in a packaged build with a real shortcut; the tray
  balloon is the fallback.
- `autoplayPolicy: 'no-user-gesture-required'` is mandatory — a timer firing 25 minutes
  later is not a user gesture, so Chromium would block the chime outright.
- `backgroundThrottling: false` keeps the chime and pulse firing while the window is
  occluded, which it almost always is.
- Every interactive element inside a `-webkit-app-region: drag` region needs
  `no-drag`, or the drag region swallows the click.
- `sink()` refuses to run while the window is focused, so the widget can never bury
  itself while you are typing a task title.

## Data

`%APPDATA%\pomodoro-widget\pomodoro.json`. Written atomically (tmp + rename) with a
`.bak` per run; an unparseable file is preserved as `pomodoro.corrupt-<ts>.json` rather
than being discarded. No network, no telemetry.

## Auto-start

Settings → *Start on login* (packaged builds only). Or drop a shortcut to the exe in
`shell:startup` — which has the side benefit of giving Windows a shortcut with the
right AppUserModelId, fixing toasts.

## Not built yet

Auto-advance to the next block exists as a setting key (`autoAdvance`) and is wired
through `timer.complete()`, but is deliberately not exposed in the UI. Also skipped for
v1: drag-and-drop tree reordering (keyboard only: `Tab`/`Shift+Tab` to nest, `Alt+↑↓`
to reorder), a global summon hotkey, and any stats beyond today's counter.
