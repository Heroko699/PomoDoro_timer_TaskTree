import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, ipcMain, powerMonitor, screen, shell } from 'electron';
import { CH, todayKey } from '../shared/constants.js';
import { isAllowedNavigation, resolveDevServerUrl, sanitizeSetting } from '../shared/settings.js';
import * as store from './store.js';
import * as tasks from './tasks.js';
import * as timer from './timer.js';
import * as zorder from './zorder.js';
import * as tray from './tray.js';
import * as notify from './notify.js';
import * as sync from './sync.js';

// Must be set before any window or notification exists, and must match build.appId,
// or Windows silently drops every toast.
app.setAppUserModelId('com.krishnam.pomodorowidget');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MARGIN = 24;

let win = null;
let isQuitting = false;
let boundsTimer = null;
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write']);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', bringForward);
  app.whenReady().then(start);
}

function data() {
  return store.get();
}

function defaultBounds(size) {
  const wa = screen.getPrimaryDisplay().workArea;
  return {
    x: Math.round(wa.x + wa.width - size.width - MARGIN),
    y: Math.round(wa.y + wa.height - size.height - MARGIN),
    width: size.width,
    height: size.height,
  };
}

/** Discard saved bounds whose centre is off every current display, then clamp. */
function validateBounds(bounds, size) {
  if (!bounds) return defaultBounds(size);
  const cx = bounds.x + (bounds.width ?? size.width) / 2;
  const cy = bounds.y + (bounds.height ?? size.height) / 2;
  const display = screen.getAllDisplays().find((d) => {
    const a = d.workArea;
    return cx >= a.x && cx <= a.x + a.width && cy >= a.y && cy <= a.y + a.height;
  });
  if (!display) return defaultBounds(size);
  const wa = display.workArea;
  return {
    width: size.width,
    height: size.height,
    x: Math.round(Math.min(Math.max(bounds.x, wa.x), wa.x + wa.width - size.width)),
    y: Math.round(Math.min(Math.max(bounds.y, wa.y), wa.y + wa.height - size.height)),
  };
}

function currentSize() {
  const d = data();
  return d.window.mode === 'expanded' ? d.window.expandedSize : d.window.compactSize;
}

function createWindow() {
  const d = data();
  const size = currentSize();
  const bounds = validateBounds(d.window.bounds, size);

  win = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    show: false,
    alwaysOnTop: false,
    hasShadow: true,
    roundedCorners: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false, // the chime and pulse must still fire when occluded
      autoplayPolicy: 'no-user-gesture-required', // or Audio.play() is blocked outright
    },
  });

  const packagedPath = path.join(__dirname, '../../dist/renderer/index.html');
  const packagedUrl = pathToFileURL(packagedPath).toString();
  const devUrl = app.isPackaged ? null : resolveDevServerUrl(process.env.VITE_DEV_SERVER_URL);
  hardenWebContents(win.webContents, { devUrl, packagedUrl });

  if (devUrl) win.loadURL(devUrl);
  else win.loadFile(packagedPath);

  // A manual reload or renderer recovery must receive a fresh snapshot even if
  // the timer is idle and therefore not producing ticks.
  win.webContents.on('did-finish-load', () => pushState());
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[renderer] process gone: ${details.reason}`);
    if (!isQuitting && details.reason !== 'clean-exit') {
      setTimeout(() => {
        if (win && !win.isDestroyed()) win.reload();
      }, 500);
    }
  });

  win.once('ready-to-show', () => {
    win.setBounds(bounds);
    win.showInactive();
    zorder.init(win);
    pushState();
  });

  win.on('blur', () => zorder.sink());
  win.on('show', () => setTimeout(() => zorder.sink(), 50));
  win.on('restore', () => setTimeout(() => zorder.sink(), 50));
  // No minimise button exists, so any minimise is Win+D or minimise-all.
  win.on('minimize', () => {
    if (!data().settings.alwaysOnBottom) return;
    zorder.unminimizeIfNeeded();
  });
  win.on('moved', persistBounds);
  win.on('resized', persistBounds);
  win.on('close', (e) => {
    if (isQuitting) return;
    e.preventDefault();
    win.hide();
  });

  return win;
}

/** Deny popups, remote/local-file navigation, webviews, and unnecessary permissions. */
function hardenWebContents(contents, { devUrl, packagedUrl }) {
  const blockUnlessTrusted = (event, targetUrl) => {
    if (!isAllowedNavigation(targetUrl, devUrl, packagedUrl)) event.preventDefault();
  };

  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', blockUnlessTrusted);
  contents.on('will-redirect', blockUnlessTrusted);
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.session.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(ALLOWED_PERMISSIONS.has(permission));
  });
  contents.session.setPermissionCheckHandler((_webContents, permission) => ALLOWED_PERMISSIONS.has(permission));
}

function persistBounds() {
  clearTimeout(boundsTimer);
  boundsTimer = setTimeout(() => {
    if (!win || win.isDestroyed()) return;
    const b = win.getBounds();
    const d = data();
    d.window.bounds = b;
    const display = screen.getDisplayMatching(b);
    d.window.displayId = display?.id ?? null;
    store.save();
  }, 500);
}

function setMode(mode) {
  const d = data();
  d.window.mode = mode === 'expanded' ? 'expanded' : 'compact';
  const size = currentSize();
  if (win && !win.isDestroyed()) {
    // Pin the bottom-right corner so expanding near a screen edge does not push the
    // panel off-screen, then re-clamp to the work area.
    const b = win.getBounds();
    const next = validateBounds(
      { x: b.x + b.width - size.width, y: b.y + b.height - size.height, width: size.width, height: size.height },
      size,
    );
    win.setBounds(next);
    d.window.bounds = next;
    setTimeout(() => zorder.sink(), 50);
  }
  store.save();
}

function bringForward() {
  if (!win || win.isDestroyed()) return;
  if (!win.isVisible()) win.show();
  zorder.raise({ focus: true });
}

function sessionSummary() {
  const d = data();
  const titles = d.session.selectedTaskIds.map((id) => d.tasks.byId[id]?.title).filter(Boolean);
  if (!titles.length) return '';
  return titles.length === 1 ? titles[0] : `${titles[0]} · +${titles.length - 1} more`;
}

function buildSnapshot(focusTaskId = null) {
  const d = data();
  const t = timer.snapshot();
  return {
    timer: t,
    settings: d.settings,
    mode: d.window.mode,
    session: {
      selectedTaskIds: d.session.selectedTaskIds,
      items: d.session.selectedTaskIds
        .map((id) => d.tasks.byId[id])
        .filter(Boolean)
        .map((n) => ({ id: n.id, title: n.title, done: n.done })),
    },
    tasks: tasks.flatten({ hideCompleted: d.settings.hideCompleted }),
    taskCompletionHistory: { ...(d.stats.taskCompletionsByDay ?? {}) },
    sync: sync.info(),
    focusTaskId,
    canUndo: tasks.canUndo(),
    today: d.stats.byDay[todayKey()] ?? { focusMs: 0, completed: 0 },
    zorderAvailable: zorder.isAvailable(),
  };
}

function pushState(focusTaskId = null) {
  if (!win || win.isDestroyed()) return;
  const snap = buildSnapshot(focusTaskId);
  try {
    if (!win.webContents.isDestroyed()) win.webContents.send(CH.STATE, snap);
  } catch (error) {
    console.warn('[renderer] state push failed:', error.message);
  }
  tray.update(snap.timer, sessionSummary());
  sync.publish(snap);
}

const COMMANDS = {
  START: () => timer.toggle(),
  PAUSE: () => timer.pause(),
  RESET: () => timer.reset(),
  SKIP: () => timer.skip(),
  ACK: () => timer.acknowledge(),
  START_FOCUS: () => timer.startFocus(),
  SET_MODE: ({ mode }) => setMode(mode),
  HIDE: () => win?.hide(),
  QUIT: () => quit(),
  OPEN_DATA_FOLDER: () => shell.openPath(app.getPath('userData')),

  TASK_ADD: ({ title, parentId }) => ({ focusTaskId: tasks.add({ title, parentId }) }),
  TASK_RENAME: ({ id, title }) => tasks.rename(id, title),
  TASK_ESTIMATE: ({ id, value }) => tasks.setEstimate(id, value),
  TASK_TOGGLE_DONE: ({ id, done }) => tasks.setDone(id, done, data().settings.cascadeComplete),
  TASK_TOGGLE_COLLAPSED: ({ id }) => tasks.toggleCollapsed(id),
  TASK_DELETE: ({ id }) => tasks.remove(id),
  TASK_DELETE_KEEP_CHILDREN: ({ id }) => tasks.removeKeepChildren(id),
  TASK_UNDO_DELETE: () => tasks.undoDelete(),
  TASK_INDENT: ({ id }) => tasks.indent(id),
  TASK_OUTDENT: ({ id }) => tasks.outdent(id),
  TASK_MOVE: ({ id, delta }) => tasks.move(id, delta),
  SESSION_TOGGLE: ({ id }) => tasks.toggleSession(id),
  SESSION_CLEAR: () => tasks.clearSession(),

  SETTINGS_SET: ({ key, value }) => {
    const next = sanitizeSetting(key, value);
    if (next === undefined) return;
    data().settings[key] = next;
    if (key === 'alwaysOnBottom') zorder.setEnabled(next);
    if (key === 'launchAtLogin') applyLaunchAtLogin(next);
    if (key === 'syncEnabled') sync.setEnabled(next);
    if (key === 'syncPort' && data().settings.syncEnabled) {
      sync.restart().catch((error) => console.warn('[sync] restart failed:', error.message));
    }
    timer.applySettings();
  },
};

function applyLaunchAtLogin(enabled) {
  if (!app.isPackaged) return; // would register electron.exe and boot a blank app
  app.setLoginItemSettings({ openAtLogin: !!enabled, path: process.execPath, args: [] });
}

function quit() {
  isQuitting = true;
  sync.stop();
  store.flush();
  app.quit();
}

function start() {
  store.init();
  tasks.validate();
  sync.init({ onInfoChanged: () => pushState() });

  createWindow();

  tray.create({
    onToggle: () => {
      timer.toggle();
      pushState();
    },
    onSkip: () => {
      timer.skip();
      pushState();
    },
    onReset: () => {
      timer.reset();
      pushState();
    },
    onShow: bringForward,
    onQuit: quit,
  });

  notify.init({
    raise: (opts) => zorder.raise(opts),
    sendAlert: (payload) => {
      try {
        if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
          win.webContents.send(CH.ALERT, payload);
        }
      } catch (error) {
        console.warn('[renderer] alert push failed:', error.message);
      }
    },
    flashTray: () => tray.flash(),
    bringForward,
    balloon: ({ title, content }) => tray.balloon({ title, content }),
  });

  // Initialize after tray + notification dependencies so an elapsed block found
  // during startup can alert and refresh immediately instead of dropping the event.
  timer.init({
    onTick: () => pushState(),
    onComplete: (payload) => {
      notify.sessionEnded(payload);
      pushState();
    },
  });

  ipcMain.on(CH.CMD, (event, msg) => {
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return;
    if (event.senderFrame && event.senderFrame !== win.webContents.mainFrame) return;
    const fn = COMMANDS[msg?.type];
    if (!fn) return;
    let result = null;
    try {
      result = fn(msg.payload ?? {});
    } catch (err) {
      console.error(`[cmd] ${msg.type} failed:`, err.message);
    }
    store.save();
    pushState(result?.focusTaskId ?? null);
  });

  powerMonitor.on('suspend', () => timer.onSuspend());
  powerMonitor.on('resume', () => {
    timer.reconcile();
    setTimeout(() => {
      zorder.unminimizeIfNeeded();
      zorder.sink();
    }, 1000);
    pushState();
  });
  powerMonitor.on('unlock-screen', () => setTimeout(() => zorder.sink(), 500));
  powerMonitor.on('shutdown', () => store.flush());

  screen.on('display-metrics-changed', reclamp);
  screen.on('display-removed', reclamp);
  screen.on('display-added', reclamp);

  applyLaunchAtLogin(data().settings.launchAtLogin);
}

function reclamp() {
  if (!win || win.isDestroyed()) return;
  const size = currentSize();
  const next = validateBounds(win.getBounds(), size);
  win.setBounds(next);
  data().window.bounds = next;
  store.save();
  setTimeout(() => zorder.sink(), 100);
}

app.on('window-all-closed', () => {
  // The widget lives in the tray; closing the window is "hide", not "quit".
});

app.on('before-quit', () => {
  isQuitting = true;
  timer.dispose();
  zorder.dispose();
  store.flush();
});
