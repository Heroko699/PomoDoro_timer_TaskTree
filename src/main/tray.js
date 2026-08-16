/**
 * A tiny pixel-art Pomodoro buddy for the system tray.
 *
 * Because the widget sits at the bottom of the z-order it is invisible while you
 * work, the tray icon is both a friendly companion and the quickest way to see how
 * much time is left. There is no canvas in the main process and nativeImage cannot
 * decode SVG, so the character and its minute badge are rasterised by hand into a
 * 32px BGRA bitmap.
 */
import { Menu, Tray, nativeImage } from 'electron';
import { PHASE, PHASE_COLOR, IDLE_COLOR, PHASE_LABEL, STATUS, formatClock } from '../shared/constants.js';

const SIZE = 32; // 2x representation of a 16px logical tray icon
const PIXEL = 2; // Draw the mascot on a 16px logical grid for crisp pixel art.
const GLYPHS = {
  0: [0b111, 0b101, 0b101, 0b101, 0b111],
  1: [0b010, 0b110, 0b010, 0b010, 0b111],
  2: [0b111, 0b001, 0b111, 0b100, 0b111],
  3: [0b111, 0b001, 0b111, 0b001, 0b111],
  4: [0b101, 0b101, 0b111, 0b001, 0b001],
  5: [0b111, 0b100, 0b111, 0b001, 0b111],
  6: [0b111, 0b100, 0b111, 0b101, 0b111],
  7: [0b111, 0b001, 0b001, 0b001, 0b001],
  8: [0b111, 0b101, 0b111, 0b101, 0b111],
  9: [0b111, 0b101, 0b111, 0b001, 0b111],
};

const iconCache = new Map();
let tray = null;
let handlers = {};
let lastKey = null;
let lastSessionTitle = null;
// Electron's Tray has no getImage(), so the current icon has to be tracked here.
let currentImage = null;

const INK = [0x3d, 0x2f, 0x3a];
const FACE = [0xff, 0xf5, 0xe8];
const BELLY = [0xff, 0xfb, 0xf3];
const BLUSH = [0xf0, 0x91, 0x9a];
const WHITE = [0xff, 0xff, 0xff];

function mix(a, b, amount) {
  return a.map((channel, index) => Math.round(channel + (b[index] - channel) * amount));
}

function put(buf, x, y, [r, g, b], a = 255) {
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return;
  const i = (y * SIZE + x) * 4;
  buf[i] = b;
  buf[i + 1] = g;
  buf[i + 2] = r;
  buf[i + 3] = a;
}

function rect(buf, x, y, width, height, color, a = 255) {
  for (let row = y; row < y + height; row += 1) {
    for (let column = x; column < x + width; column += 1) {
      put(buf, column, row, color, a);
    }
  }
}

function logicalRect(buf, x, y, width, height, color, a = 255) {
  rect(buf, x * PIXEL, y * PIXEL, width * PIXEL, height * PIXEL, color, a);
}

function logicalCell(buf, x, y, color, a = 255) {
  logicalRect(buf, x, y, 1, 1, color, a);
}

function roundedRect(buf, x, y, width, height, radius, color) {
  const right = x + width - 1;
  const bottom = y + height - 1;
  for (let row = y; row <= bottom; row += 1) {
    for (let column = x; column <= right; column += 1) {
      const dx = Math.min(column - x, right - column);
      const dy = Math.min(row - y, bottom - row);
      if (dx < radius && dy < radius) {
        const cornerX = radius - dx;
        const cornerY = radius - dy;
        if (cornerX * cornerX + cornerY * cornerY > radius * radius) continue;
      }
      put(buf, column, row, color);
    }
  }
}

function pixelShape(buf, rows, ox, oy, color) {
  for (let row = 0; row < rows.length; row += 1) {
    for (let column = 0; column < rows[row].length; column += 1) {
      if (rows[row][column] !== '#') continue;
      logicalCell(buf, ox + column, oy + row, color);
    }
  }
}

function drawGlyph(buf, digit, ox, oy, scale, color) {
  const rows = GLYPHS[digit];
  if (!rows) return;
  for (let ry = 0; ry < 5; ry += 1) {
    for (let rx = 0; rx < 3; rx += 1) {
      if (!(rows[ry] & (1 << (2 - rx)))) continue;
      for (let sy = 0; sy < scale; sy += 1) {
        for (let sx = 0; sx < scale; sx += 1) {
          put(buf, ox + rx * scale + sx, oy + ry * scale + sy, color);
        }
      }
    }
  }
}

function drawMinuteBadge(buf, minutes, badgeColor) {
  const text = String(Math.max(0, Math.min(99, Math.round(minutes ?? 0))));
  const scale = 2;
  const gap = 1;
  const glyphWidth = 3 * scale;
  const totalWidth = text.length * glyphWidth + (text.length - 1) * gap;
  const badgeWidth = Math.max(12, totalWidth + 4);
  const badgeX = SIZE - badgeWidth - 1;
  const badgeY = 1;

  // The dark rim makes the digits survive both the coloured tile and Windows'
  // small tray scaling. The buddy's little bubble intentionally overlaps its ear.
  roundedRect(buf, badgeX - 1, badgeY - 1, badgeWidth + 2, 15, 4, INK);
  roundedRect(buf, badgeX, badgeY, badgeWidth, 13, 3, badgeColor);

  let ox = badgeX + Math.round((badgeWidth - totalWidth) / 2);
  const oy = badgeY + 2;
  for (const ch of text) {
    drawGlyph(buf, Number(ch), ox, oy, scale, WHITE);
    ox += glyphWidth + gap;
  }
}

function drawPauseMark(buf) {
  // Keep the original bottom-right pause cue, now sitting on top of the buddy's
  // coloured tile so it remains visible even when the minute bubble is present.
  logicalRect(buf, 12, 12, 1, 3, WHITE);
  logicalRect(buf, 14, 12, 1, 3, WHITE);
}

function drawDoneMark(buf) {
  // A tiny check-and-sparkle cue makes a completed block feel celebratory rather
  // than merely stopped. It also gives DONE a visual state distinct from PAUSED.
  logicalCell(buf, 12, 13, WHITE);
  logicalCell(buf, 13, 14, WHITE);
  logicalCell(buf, 14, 13, WHITE);
  logicalCell(buf, 14, 12, WHITE);
  logicalCell(buf, 15, 11, WHITE);
  logicalCell(buf, 2, 2, WHITE);
  logicalCell(buf, 2, 4, WHITE);
  logicalRect(buf, 1, 3, 3, 1, WHITE);
}

function renderIcon({ phase, status, minutes }) {
  const buf = Buffer.alloc(SIZE * SIZE * 4);
  // Preserve the established status/phase palette: idle and paused are neutral,
  // while running and done retain the focus/short-break/long-break accent.
  const accent = status === STATUS.IDLE || status === STATUS.PAUSED ? IDLE_COLOR : PHASE_COLOR[phase] ?? IDLE_COLOR;
  const accentDark = mix(accent, INK, 0.45);
  const accentLight = mix(accent, WHITE, 0.33);
  const body = mix(accent, WHITE, 0.58);

  // A softly rounded coloured tile keeps the icon legible against light and dark
  // Windows trays, while the mascot itself supplies the cute, clickable presence.
  roundedRect(buf, 1, 1, SIZE - 2, SIZE - 2, 6, accentDark);
  roundedRect(buf, 2, 2, SIZE - 4, SIZE - 4, 5, accent);
  logicalCell(buf, 1, 1, accentLight);

  // Seated body and paws.
  pixelShape(buf, [
    '...####...',
    '..######..',
    '.########.',
    '.########.',
    '.########.',
    '..######..',
    '.##..##...',
  ], 1, 8, INK);
  logicalRect(buf, 3, 9, 6, 4, body);
  logicalRect(buf, 2, 10, 8, 2, body);
  logicalRect(buf, 3, 13, 6, 1, BELLY);
  logicalRect(buf, 2, 14, 2, 1, FACE);
  logicalRect(buf, 7, 14, 2, 1, FACE);

  // Round-eared head with a warm cream face and a phase-coloured collar.
  pixelShape(buf, [
    '...##...##',
    '..###.###.',
    '.########.',
    '##########',
    '##########',
    '##########',
    '##########',
    '.########.',
    '..######..',
  ], 1, 1, INK);
  logicalCell(buf, 4, 2, accentLight);
  logicalCell(buf, 8, 2, accentLight);
  logicalRect(buf, 3, 4, 6, 4, FACE);
  logicalRect(buf, 4, 3, 4, 1, FACE);
  logicalRect(buf, 4, 8, 4, 1, FACE);
  logicalRect(buf, 4, 9, 4, 1, accent);
  logicalCell(buf, 5, 6, INK);
  logicalCell(buf, 8, 6, INK);
  logicalCell(buf, 4, 7, BLUSH);
  logicalCell(buf, 9, 7, BLUSH);
  logicalCell(buf, 6, 8, INK);
  logicalCell(buf, 7, 8, INK);

  // A small tail peeks out on the buddy's right side.
  logicalCell(buf, 10, 10, INK);
  logicalCell(buf, 11, 11, INK);
  logicalCell(buf, 10, 12, INK);
  logicalCell(buf, 10, 10, body);
  logicalCell(buf, 11, 11, body);

  drawMinuteBadge(buf, minutes, INK);
  if (status === STATUS.PAUSED) drawPauseMark(buf);
  if (status === STATUS.DONE) drawDoneMark(buf);

  return nativeImage.createFromBitmap(buf, { width: SIZE, height: SIZE, scaleFactor: 2 });
}

function iconFor(key, spec) {
  let img = iconCache.get(key);
  if (!img) {
    img = renderIcon(spec);
    iconCache.set(key, img);
  }
  return img;
}

export function create(h) {
  handlers = h;
  lastKey = null;
  lastSessionTitle = null;
  currentImage = iconFor(`${PHASE.FOCUS}:${STATUS.IDLE}:25`, {
    phase: PHASE.FOCUS,
    status: STATUS.IDLE,
    minutes: 25,
  });
  tray = new Tray(currentImage);
  tray.setToolTip('Pomodoro Widget');
  tray.on('click', () => handlers.onShow?.());
  return tray;
}

/** Called every tick but early-returns unless (phase, status, minutes) changed. */
export function update(state, sessionTitle) {
  if (!tray) return;
  const minutes = Math.ceil(state.remainingMs / 60000);
  const key = `${state.phase}:${state.status}:${minutes}`;
  const iconChanged = key !== lastKey;
  if (iconChanged) {
    lastKey = key;
    currentImage = iconFor(key, { phase: state.phase, status: state.status, minutes });
    tray.setImage(currentImage);
  }
  if (!iconChanged && sessionTitle === lastSessionTitle) return;

  lastSessionTitle = sessionTitle;
  const label = PHASE_LABEL[state.phase] ?? 'Focus';
  const status =
    state.status === STATUS.DONE
      ? 'complete'
      : state.status === STATUS.PAUSED
        ? `${formatClock(state.remainingMs)} left · paused`
        : state.status === STATUS.IDLE
          ? `${formatClock(state.remainingMs)} · not started`
          : `${formatClock(state.remainingMs)} left`;
  tray.setToolTip([`${label} · ${status}`, sessionTitle].filter(Boolean).join('\n'));
  rebuildMenu(state);
}

function rebuildMenu(state) {
  if (!tray) return;
  const running = state.status === STATUS.RUNNING;
  const done = state.status === STATUS.DONE;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: done ? 'Start next block' : running ? 'Pause' : state.status === STATUS.PAUSED ? 'Resume' : 'Start focus',
        click: () => handlers.onToggle?.(),
      },
      { label: 'Skip', click: () => handlers.onSkip?.() },
      { label: 'Reset', click: () => handlers.onReset?.() },
      { type: 'separator' },
      { label: 'Show widget', click: () => handlers.onShow?.() },
      { type: 'separator' },
      { label: 'Quit', click: () => handlers.onQuit?.() },
    ]),
  );
}

/** Brief attention flash — the widget has no taskbar button to flash instead. */
export function flash(durationMs = 5000, intervalMs = 500) {
  if (!tray || !currentImage) return;
  const normal = currentImage;
  // A fully transparent icon of the same size, alternated with the real one.
  const blank = nativeImage.createFromBitmap(Buffer.alloc(SIZE * SIZE * 4), {
    width: SIZE,
    height: SIZE,
    scaleFactor: 2,
  });
  let on = false;
  const started = Date.now();
  const id = setInterval(() => {
    if (!tray || Date.now() - started > durationMs) {
      clearInterval(id);
      if (tray) tray.setImage(normal);
      lastKey = null; // force the next update() to repaint
      return;
    }
    on = !on;
    // Never pass a falsy image: Electron throws "Failed to load image from path ''"
    // and an uncaught throw here kills the main process.
    tray.setImage(on ? blank : normal);
  }, intervalMs);
  if (id.unref) id.unref();
}

/** Exposed for tests: the icon currently shown in the tray. */
export function getCurrentImage() {
  return currentImage;
}

/** Fallback for when a native toast cannot be delivered. Has no AUMID requirement. */
export function balloon({ title, content }) {
  try {
    tray?.displayBalloon({ title, content, iconType: 'info' });
  } catch (err) {
    console.warn('[tray] balloon failed:', err.message);
  }
}

export function destroy() {
  tray?.destroy();
  tray = null;
  lastKey = null;
  lastSessionTitle = null;
}
