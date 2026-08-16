import { MAX_DEPTH, todayKey } from '../shared/constants.js';
import * as store from './store.js';

let lastDeleted = null; // in-memory single-level undo, discarded on quit

function db() {
  return store.get().tasks;
}

function recordCompletion(state, at) {
  const key = todayKey(new Date(at));
  const history = state.stats.taskCompletionsByDay ?? (state.stats.taskCompletionsByDay = {});
  history[key] = Math.max(0, Number(history[key]) || 0) + 1;
}

function newId() {
  return `t_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function siblingIds(parentId) {
  const t = db();
  return parentId ? t.byId[parentId]?.childIds ?? [] : t.rootIds;
}

function resequence(parentId) {
  siblingIds(parentId).forEach((id, i) => {
    const n = db().byId[id];
    if (n) n.order = i;
  });
}

export function makeNode(title, parentId = null) {
  return {
    id: newId(),
    title: String(title ?? '').slice(0, 200),
    notes: '',
    parentId,
    childIds: [],
    order: 0,
    collapsed: false,
    done: false,
    doneVia: null, // null | 'self' | 'parent'
    completedAt: null,
    createdAt: Date.now(),
    estimatePomodoros: 0,
    ownPomodoros: 0,
    archived: false,
  };
}

export function depthOf(id) {
  const t = db();
  let d = 0;
  let cur = t.byId[id];
  while (cur?.parentId) {
    d += 1;
    cur = t.byId[cur.parentId];
    if (d > 64) break; // cycle guard; validate() repairs the underlying data
  }
  return d;
}

export function descendantIds(id, out = []) {
  const node = db().byId[id];
  if (!node) return out;
  for (const cid of node.childIds) {
    out.push(cid);
    descendantIds(cid, out);
  }
  return out;
}

export function ancestorIds(id) {
  const t = db();
  const out = [];
  let cur = t.byId[id];
  let guard = 0;
  while (cur?.parentId && guard++ < 64) {
    out.push(cur.parentId);
    cur = t.byId[cur.parentId];
  }
  return out;
}

export function add({ title, parentId = null }) {
  const t = db();
  if (parentId && !t.byId[parentId]) parentId = null;
  if (parentId && depthOf(parentId) + 1 >= MAX_DEPTH) parentId = t.byId[parentId].parentId;
  const node = makeNode(title, parentId);
  t.byId[node.id] = node;
  siblingIds(parentId).push(node.id);
  resequence(parentId);
  if (parentId) t.byId[parentId].collapsed = false;
  return node.id;
}

export function rename(id, title) {
  const node = db().byId[id];
  if (node) node.title = String(title ?? '').slice(0, 200);
}

export function setEstimate(id, n) {
  const node = db().byId[id];
  if (node) node.estimatePomodoros = Math.max(0, Math.min(99, Math.floor(Number(n) || 0)));
}

export function toggleCollapsed(id) {
  const node = db().byId[id];
  if (node) node.collapsed = !node.collapsed;
}

/**
 * Complete/uncomplete. With cascadeComplete, completing a parent completes its
 * descendants as doneVia:'parent'; uncompleting reverts ONLY those, so anything the
 * user ticked themselves survives. That makes the operation cleanly reversible
 * without an undo stack.
 */
export function setDone(id, done, cascade = true) {
  const state = store.get();
  const t = state.tasks;
  const node = t.byId[id];
  if (!node) return;
  const now = Date.now();
  const wasDone = node.done;
  node.done = !!done;
  node.doneVia = done ? 'self' : null;
  node.completedAt = done ? now : null;
  if (done && !wasDone) recordCompletion(state, now);
  if (!cascade) return;
  for (const cid of descendantIds(id)) {
    const child = t.byId[cid];
    if (!child) continue;
    if (done) {
      if (!child.done) {
        child.done = true;
        child.doneVia = 'parent';
        child.completedAt = now;
        recordCompletion(state, now);
      }
    } else if (child.doneVia === 'parent') {
      child.done = false;
      child.doneVia = null;
      child.completedAt = null;
    }
  }
}

function detach(id) {
  const t = db();
  const node = t.byId[id];
  if (!node) return;
  const list = siblingIds(node.parentId);
  const i = list.indexOf(id);
  if (i !== -1) list.splice(i, 1);
  resequence(node.parentId);
}

/** Delete a subtree. Pomodoro history is preserved in stats.orphanedPomodoros. */
export function remove(id) {
  const state = store.get();
  const t = state.tasks;
  const node = t.byId[id];
  if (!node) return;
  const ids = [id, ...descendantIds(id)];
  const removedIds = new Set(ids);
  const removed = {};
  let orphaned = 0;
  for (const rid of ids) {
    if (t.byId[rid]) {
      orphaned += t.byId[rid].ownPomodoros || 0;
      removed[rid] = t.byId[rid];
      delete t.byId[rid];
    }
  }
  detach(id);

  // A healthy tree has exactly one reference to every node, but older/corrupt
  // data can leave a deleted node in both a parent's childIds and rootIds (or
  // duplicated in either list). Scrub every surviving container so the deleted
  // subtree cannot remain reachable while it is in the undo buffer. Keep the
  // removed nodes' own childIds intact so undo can restore the subtree exactly.
  let rootsChanged = false;
  for (let i = t.rootIds.length - 1; i >= 0; i -= 1) {
    if (removedIds.has(t.rootIds[i])) {
      t.rootIds.splice(i, 1);
      rootsChanged = true;
    }
  }
  if (rootsChanged) resequence(null);
  for (const survivor of Object.values(t.byId)) {
    if (removedIds.has(survivor.id) || !Array.isArray(survivor.childIds)) continue;
    const originalLength = survivor.childIds.length;
    survivor.childIds = survivor.childIds.filter((childId) => !removedIds.has(childId));
    if (survivor.childIds.length !== originalLength) resequence(survivor.id);
  }

  state.stats.orphanedPomodoros += orphaned;
  const wasSelected = state.session.selectedTaskIds.filter((s) => ids.includes(s));
  state.session.selectedTaskIds = state.session.selectedTaskIds.filter((s) => !ids.includes(s));
  lastDeleted = {
    rootId: id,
    parentId: node.parentId,
    order: node.order,
    nodes: removed,
    orphaned,
    selected: wasSelected,
    at: Date.now(),
  };
}

/** Delete one node but keep its children, reparented to the node's own parent. */
export function removeKeepChildren(id) {
  const state = store.get();
  const t = state.tasks;
  const node = t.byId[id];
  if (!node) return;
  const list = siblingIds(node.parentId);
  const at = list.indexOf(id);
  const kids = [...node.childIds];
  for (const cid of kids) {
    const child = t.byId[cid];
    if (child) child.parentId = node.parentId;
  }
  if (at !== -1) list.splice(at, 1, ...kids);
  delete t.byId[id];
  state.stats.orphanedPomodoros += node.ownPomodoros || 0;
  state.session.selectedTaskIds = state.session.selectedTaskIds.filter((s) => s !== id);
  resequence(node.parentId);
  lastDeleted = null;
}

export function canUndo() {
  return !!lastDeleted;
}

export function undoDelete() {
  if (!lastDeleted) return;
  const state = store.get();
  const t = state.tasks;
  Object.assign(t.byId, lastDeleted.nodes);
  const list = lastDeleted.parentId ? t.byId[lastDeleted.parentId]?.childIds : t.rootIds;
  if (list) {
    // A stale reference may have survived an interrupted delete or a malformed
    // file. Never insert a second root/child reference while undoing.
    if (!list.includes(lastDeleted.rootId)) {
      list.splice(Math.min(lastDeleted.order, list.length), 0, lastDeleted.rootId);
    }
    resequence(lastDeleted.parentId);
  }
  state.stats.orphanedPomodoros = Math.max(0, state.stats.orphanedPomodoros - lastDeleted.orphaned);
  for (const s of lastDeleted.selected) {
    if (!state.session.selectedTaskIds.includes(s)) state.session.selectedTaskIds.push(s);
  }
  lastDeleted = null;
}

export function indent(id) {
  const t = db();
  const node = t.byId[id];
  if (!node) return;
  const list = siblingIds(node.parentId);
  const i = list.indexOf(id);
  if (i <= 0) return; // nothing to nest under
  const newParentId = list[i - 1];
  if (depthOf(newParentId) + 1 >= MAX_DEPTH) return;
  list.splice(i, 1);
  resequence(node.parentId);
  node.parentId = newParentId;
  t.byId[newParentId].childIds.push(id);
  t.byId[newParentId].collapsed = false;
  resequence(newParentId);
}

export function outdent(id) {
  const t = db();
  const node = t.byId[id];
  if (!node?.parentId) return;
  const parent = t.byId[node.parentId];
  const grandId = parent.parentId;
  const pList = parent.childIds;
  const i = pList.indexOf(id);
  if (i !== -1) pList.splice(i, 1);
  resequence(parent.id);
  const gList = siblingIds(grandId);
  gList.splice(gList.indexOf(parent.id) + 1, 0, id);
  node.parentId = grandId;
  resequence(grandId);
}

export function move(id, delta) {
  const t = db();
  const node = t.byId[id];
  if (!node) return;
  const list = siblingIds(node.parentId);
  const i = list.indexOf(id);
  const j = i + delta;
  if (i === -1 || j < 0 || j >= list.length) return;
  list.splice(j, 0, list.splice(i, 1)[0]);
  resequence(node.parentId);
}

export function toggleSession(id) {
  const state = store.get();
  if (!state.tasks.byId[id]) return;
  const sel = state.session.selectedTaskIds;
  const i = sel.indexOf(id);
  if (i === -1) {
    sel.push(id);
    if (!state.session.startedAt) state.session.startedAt = Date.now();
  } else {
    sel.splice(i, 1);
  }
}

export function clearSession() {
  const state = store.get();
  state.session.selectedTaskIds = [];
  state.session.startedAt = null;
}

/**
 * Credit one pomodoro to the current selection.
 *
 * The ancestor rule: when both a parent and one of its descendants are selected, only
 * the *deepest* nodes are credited. Crediting both would make the parent's rollup jump
 * by two for a single pomodoro. Dropping the ancestor rather than the descendant keeps
 * the detail of which subtask the time went to — the parent still gains +1 through the
 * rollup either way. This has to happen here, not in the UI.
 */
export function creditPomodoro(selectedIds) {
  const t = db();
  const alive = (selectedIds || []).filter((id) => t.byId[id]);
  const covered = new Set();
  for (const id of alive) for (const a of ancestorIds(id)) covered.add(a);
  const credited = alive.filter((id) => !covered.has(id));
  for (const id of credited) t.byId[id].ownPomodoros += 1;
  return credited;
}

/** Post-order rollups, recomputed per snapshot so they can never go stale. */
export function computeRollups() {
  const t = db();
  const totals = new Map();
  const walk = (id) => {
    const node = t.byId[id];
    if (!node) return { pomodoros: 0, estimate: 0, done: 0, count: 0 };
    let pomodoros = node.ownPomodoros || 0;
    let estimate = node.estimatePomodoros || 0;
    let done = 0;
    let count = 0;
    for (const cid of node.childIds) {
      const c = walk(cid);
      pomodoros += c.pomodoros;
      estimate += c.estimate;
      done += c.done;
      count += c.count;
    }
    if (node.childIds.length === 0) {
      count += 1;
      if (node.done) done += 1;
    }
    const r = { pomodoros, estimate, done, count };
    totals.set(id, r);
    return r;
  };
  for (const rid of t.rootIds) walk(rid);
  return totals;
}

/** Flattened, render-ready tree honouring `collapsed` and the hideCompleted setting. */
export function flatten({ hideCompleted = false } = {}) {
  const t = db();
  const totals = computeRollups();
  const out = [];
  const walk = (id, depth) => {
    const node = t.byId[id];
    if (!node || node.archived) return;
    if (hideCompleted && node.done) {
      // A completed parent may still contain open work when cascade completion
      // is disabled. Promote visible descendants instead of hiding them too.
      if (!node.collapsed) for (const cid of node.childIds) walk(cid, depth);
      return;
    }
    const roll = totals.get(id) ?? { pomodoros: 0, estimate: 0, done: 0, count: 0 };
    out.push({
      id: node.id,
      title: node.title,
      depth,
      done: node.done,
      doneVia: node.doneVia,
      collapsed: node.collapsed,
      hasChildren: node.childIds.length > 0,
      ownPomodoros: node.ownPomodoros,
      totalPomodoros: roll.pomodoros,
      estimate: node.estimatePomodoros,
      totalEstimate: roll.estimate,
      childDone: roll.done,
      childCount: roll.count,
    });
    if (!node.collapsed) for (const cid of node.childIds) walk(cid, depth + 1);
  };
  for (const rid of t.rootIds) walk(rid, 0);
  return out;
}

/** Repair structural damage on every load. Silent, but logged. */
export function validate() {
  const state = store.get();
  const t = state.tasks;
  const fixes = [];

  if (!t.byId || typeof t.byId !== 'object') {
    t.byId = {};
    fixes.push('byId reset');
  }
  if (!Array.isArray(t.rootIds)) {
    t.rootIds = [];
    fixes.push('rootIds reset');
  }

  for (const [id, node] of Object.entries(t.byId)) {
    if (!node || typeof node !== 'object') {
      delete t.byId[id];
      fixes.push(`dropped malformed ${id}`);
      continue;
    }
    node.id = id;
    node.title = typeof node.title === 'string' ? node.title : '';
    node.childIds = Array.isArray(node.childIds) ? node.childIds.filter((c) => t.byId[c]) : [];
    node.ownPomodoros = Math.max(0, Math.floor(Number(node.ownPomodoros) || 0));
    node.estimatePomodoros = Math.max(0, Math.floor(Number(node.estimatePomodoros) || 0));
    node.done = !!node.done;
    node.collapsed = !!node.collapsed;
    node.archived = !!node.archived;
    if (node.parentId && !t.byId[node.parentId]) {
      node.parentId = null;
      fixes.push(`re-rooted ${id}`);
    }
  }

  // Break parent cycles and cap hostile/deep persisted chains. Walking only up
  // to MAX_DEPTH keeps validation O(node count * MAX_DEPTH) even for malformed
  // files that contain tens of thousands of linked nodes.
  for (const id of Object.keys(t.byId)) {
    const seen = new Set([id]);
    const start = t.byId[id];
    let cur = t.byId[id];
    let depth = 0;
    while (cur?.parentId && depth < MAX_DEPTH) {
      if (seen.has(cur.parentId)) {
        cur.parentId = null;
        fixes.push(`broke cycle at ${cur.id}`);
        break;
      }
      seen.add(cur.parentId);
      cur = t.byId[cur.parentId];
      depth += 1;
    }
    if (start?.parentId && depth >= MAX_DEPTH) {
      start.parentId = null;
      fixes.push(`re-rooted deep node ${id}`);
    }
  }

  // Rebuild rootIds / childIds from parentId, which is the authority after repair.
  const rootOrder = new Map(t.rootIds.map((id, i) => [id, i]));
  const childOrder = new Map();
  for (const node of Object.values(t.byId)) {
    node.childIds.forEach((c, i) => childOrder.set(`${node.id}:${c}`, i));
  }
  const roots = [];
  const kids = new Map();
  for (const node of Object.values(t.byId)) {
    if (node.parentId) {
      if (!kids.has(node.parentId)) kids.set(node.parentId, []);
      kids.get(node.parentId).push(node.id);
    } else {
      roots.push(node.id);
    }
  }
  const sortBy = (map, prefix) => (a, b) => {
    const ai = map.get(prefix ? `${prefix}:${a}` : a) ?? Number.MAX_SAFE_INTEGER;
    const bi = map.get(prefix ? `${prefix}:${b}` : b) ?? Number.MAX_SAFE_INTEGER;
    return ai - bi;
  };
  roots.sort(sortBy(rootOrder, ''));
  t.rootIds = roots;
  for (const node of Object.values(t.byId)) {
    node.childIds = (kids.get(node.id) ?? []).sort(sortBy(childOrder, node.id));
  }
  resequence(null);
  for (const node of Object.values(t.byId)) resequence(node.id);

  const sel = Array.isArray(state.session.selectedTaskIds) ? state.session.selectedTaskIds : [];
  state.session.selectedTaskIds = [...new Set(sel.filter((id) => t.byId[id]))];

  if (fixes.length) console.warn('[tasks] repaired data:', fixes.join('; '));
}
