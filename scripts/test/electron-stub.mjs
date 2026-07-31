/**
 * Minimal stand-in for the `electron` module so the main-process logic can be tested
 * in plain Node. Only the surface the tested modules actually touch is implemented.
 */
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

let userData = path.join(os.tmpdir(), `pomo-smoke-${process.pid}`);

export const app = {
  getPath(name) {
    if (name === 'userData') {
      fs.mkdirSync(userData, { recursive: true });
      return userData;
    }
    return os.tmpdir();
  },
  setPath(name, value) {
    if (name === 'userData') userData = value;
  },
  whenReady: async () => {},
  exit: (code) => process.exit(code),
  quit: () => {},
  on: () => {},
  isPackaged: false,
  setAppUserModelId: () => {},
  requestSingleInstanceLock: () => true,
  setLoginItemSettings: () => {},
};

export class Notification {
  static isSupported() {
    return true;
  }
  show() {}
  on() {}
}

export const Menu = { buildFromTemplate: () => ({}) };

/** Records every image the tray is given, so tests can assert none were falsy. */
export const trayCalls = { images: [] };

export class Tray {
  constructor(image) {
    Tray.assertImage(image);
    trayCalls.images.push(image);
  }
  static assertImage(image) {
    // Mirrors the real failure: Electron throws this and it kills the main process.
    if (!image) throw new Error("Failed to load image from path ''");
  }
  setImage(image) {
    Tray.assertImage(image);
    trayCalls.images.push(image);
  }
  setToolTip() {}
  setContextMenu() {}
  displayBalloon() {}
  destroy() {}
  on() {}
}
export const nativeImage = {
  createFromBitmap: (buffer, opts) => ({ buffer, ...opts }),
};
export const ipcMain = { on: () => {} };
export const shell = { openPath: () => {} };
export const screen = { on: () => {}, getAllDisplays: () => [], getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }), getDisplayMatching: () => ({ id: 1 }) };
export const powerMonitor = { on: () => {} };
export class BrowserWindow {}

export default { app, Notification, Menu, Tray, nativeImage, ipcMain, shell, screen, powerMonitor, BrowserWindow };
