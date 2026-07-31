/**
 * Always-on-bottom window behaviour via user32.
 *
 * The widget is a normal, focusable window that is pushed to the bottom of the
 * z-order so it sinks behind whatever you are working in, but stays visible on the
 * desktop (Win+D / minimise-all). It is deliberately NOT parented to WorkerW: a
 * wallpaper-pinned window does not receive mouse input, which would make the task
 * list unclickable.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const HWND_TOP = 0n;
const HWND_BOTTOM = 1n;
const SWP_NOSIZE = 0x0001;
const SWP_NOMOVE = 0x0002;
const SWP_NOACTIVATE = 0x0010;
const SWP_NOOWNERZORDER = 0x0200;
const GWL_EXSTYLE = -20;
const WS_EX_TOOLWINDOW = 0x00000080;
const SW_SHOWNOACTIVATE = 4;
const GW_HWNDPREV = 3;

const SINK_FLAGS = SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_NOOWNERZORDER;

let api = null;
let win = null;
let hwnd = null;
let watchdog = null;
let boostUntil = 0;
let enabled = true;
let available = false;

function load() {
  if (api || process.platform !== 'win32') return api;
  try {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    api = {
      // HWNDs are declared as uint64, not void*: getNativeWindowHandle() returns a
      // Buffer *containing* the handle, so passing a pointer to that buffer would
      // silently target the wrong window.
      SetWindowPos: user32.func(
        'bool __stdcall SetWindowPos(uint64 hWnd, uint64 hWndInsertAfter, int X, int Y, int cx, int cy, uint32 uFlags)',
      ),
      IsIconic: user32.func('bool __stdcall IsIconic(uint64 hWnd)'),
      ShowWindow: user32.func('bool __stdcall ShowWindow(uint64 hWnd, int nCmdShow)'),
      GetWindowLongPtrW: user32.func('int64 __stdcall GetWindowLongPtrW(uint64 hWnd, int nIndex)'),
      SetWindowLongPtrW: user32.func(
        'int64 __stdcall SetWindowLongPtrW(uint64 hWnd, int nIndex, int64 dwNewLong)',
      ),
      FindWindowW: user32.func('uint64 __stdcall FindWindowW(str16 lpClassName, str16 lpWindowName)'),
      GetWindow: user32.func('uint64 __stdcall GetWindow(uint64 hWnd, uint32 uCmd)'),
      IsWindowVisible: user32.func('bool __stdcall IsWindowVisible(uint64 hWnd)'),
      GetClassNameW: user32.func('int __stdcall GetClassNameW(uint64 hWnd, _Out_ uint16_t *buf, int nMaxCount)'),
    };
    available = true;
  } catch (err) {
    console.error('[zorder] koffi unavailable, always-on-bottom disabled:', err.message);
    api = null;
    available = false;
  }
  return api;
}

export function isAvailable() {
  return available;
}

function handle() {
  if (hwnd !== null) return hwnd;
  if (!win || win.isDestroyed()) return null;
  try {
    hwnd = win.getNativeWindowHandle().readBigUInt64LE(0);
  } catch (err) {
    console.error('[zorder] could not read window handle:', err.message);
    return null;
  }
  return hwnd;
}

function classNameOf(h) {
  try {
    const buf = new Uint16Array(64);
    const n = api.GetClassNameW(h, buf, 64);
    if (!n) return '';
    return String.fromCharCode(...buf.subarray(0, n));
  } catch {
    return '';
  }
}

/**
 * The window immediately above the desktop's wallpaper stack.
 *
 * HWND_BOTTOM is not usable here: on Windows 11 the wallpaper is painted by a WorkerW
 * window that sits *above* Progman, so a window at the true bottom is hidden by the
 * wallpaper itself and is never visible — not even on Show Desktop. Sinking to just
 * above that stack keeps the widget behind every real application while leaving it
 * visible on the desktop.
 *
 * Returns the handle to insert ourselves after, or null to fall back to HWND_BOTTOM.
 */
function desktopAnchor(self) {
  try {
    const progman = api.FindWindowW('Progman', null);
    if (!progman) return null;
    let bottom = BigInt(progman);
    let above = BigInt(api.GetWindow(bottom, GW_HWNDPREV) || 0);
    let guard = 0;
    // Climb past every consecutive wallpaper window sitting above Progman. Our own
    // window must be skipped too — an Electron window reports the same class as
    // Chrome, and inserting a window after itself is a silent no-op.
    while (above && guard++ < 32) {
      const cls = classNameOf(above);
      const isWallpaper = cls === 'WorkerW' || cls === 'Progman' || cls === 'SHELLDLL_DefView';
      if (!isWallpaper && above !== self) break;
      bottom = above;
      above = BigInt(api.GetWindow(bottom, GW_HWNDPREV) || 0);
    }
    // `above` is the lowest real application window; inserting after it puts us
    // directly on top of the wallpaper stack and below everything else.
    return above || null;
  } catch {
    return null;
  }
}

export function init(browserWindow) {
  win = browserWindow;
  hwnd = null;
  if (!load()) return;
  const h = handle();
  if (h === null) return;
  try {
    // Keeps the widget out of Alt+Tab and helps it survive Show-Desktop. This is a
    // different mechanism from Electron's skipTaskbar, so both are worth setting.
    const style = api.GetWindowLongPtrW(h, GWL_EXSTYLE);
    api.SetWindowLongPtrW(h, GWL_EXSTYLE, BigInt(style) | BigInt(WS_EX_TOOLWINDOW));
  } catch (err) {
    console.warn('[zorder] could not apply WS_EX_TOOLWINDOW:', err.message);
  }
  sink({ force: true });
  startWatchdog();
}

export function setEnabled(value) {
  enabled = !!value;
  if (enabled) sink({ force: true });
  else raise({ focus: false });
}

/** Push to the bottom of the z-order. Never buries a window the user is using. */
export function sink({ force = false } = {}) {
  if (!enabled || !available || !win || win.isDestroyed()) return;
  if (!force) {
    if (win.isFocused()) return;
    if (Date.now() < boostUntil) return;
  }
  const h = handle();
  if (h === null) return;
  try {
    const anchor = desktopAnchor(h);
    api.SetWindowPos(h, anchor ?? HWND_BOTTOM, 0, 0, 0, 0, SINK_FLAGS);
  } catch (err) {
    console.warn('[zorder] sink failed:', err.message);
  }
}

/**
 * Bring the widget to the front. `holdMs` keeps it there without stealing keyboard
 * focus — this is what makes the end-of-block alert usable despite the widget
 * normally sitting behind everything.
 */
export function raise({ focus = false, holdMs = 0 } = {}) {
  if (!win || win.isDestroyed()) return;
  boostUntil = Math.max(boostUntil, Date.now() + Math.max(0, holdMs));
  if (!win.isVisible()) win.showInactive();
  const h = handle();
  if (available && h !== null) {
    try {
      api.SetWindowPos(h, HWND_TOP, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE);
    } catch (err) {
      console.warn('[zorder] raise failed:', err.message);
    }
  }
  if (focus) {
    boostUntil = 0;
    win.show();
    win.focus();
  } else if (holdMs > 0) {
    setTimeout(() => sink(), holdMs + 50);
  }
}

/**
 * Show-Desktop / minimise-all survival. The widget has no minimise button, so any
 * minimise event is Win+D or "minimise all" — restoring unconditionally is safe.
 */
export function unminimizeIfNeeded() {
  if (!enabled || !win || win.isDestroyed()) return;
  const h = handle();
  if (available && h !== null) {
    try {
      if (api.IsIconic(h)) {
        api.ShowWindow(h, SW_SHOWNOACTIVATE); // no activation, less flicker than restore()
        sink({ force: true });
      }
      return;
    } catch {
      /* fall through to the Electron path */
    }
  }
  if (win.isMinimized()) {
    win.restore();
    sink({ force: true });
  }
}

function startWatchdog() {
  stopWatchdog();
  // One FFI call every 2s. Cheap, and it is what makes this survive the many
  // undocumented ways Windows re-orders windows (UAC, RDP, Explorer restarts,
  // fullscreen apps exiting).
  // 250ms rather than something lazier: this interval is what restores the widget
  // after Show Desktop, so anything slower shows up as a visible lag when the user
  // hits Win+D. The work is a handful of FFI calls — microseconds.
  watchdog = setInterval(() => {
    if (!enabled || !win || win.isDestroyed()) return;
    if (win.isFocused() || Date.now() < boostUntil) return;
    unminimizeIfNeeded();
    sink();
  }, 250);
  if (watchdog.unref) watchdog.unref();
}

function stopWatchdog() {
  if (watchdog) clearInterval(watchdog);
  watchdog = null;
}

export function dispose() {
  stopWatchdog();
  win = null;
  hwnd = null;
}
