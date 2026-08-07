const send = (type, payload) => window.pomo.send(type, payload);

let focusAfterRender = null;

/** Ask for a node's title input to receive focus once the next render lands. */
export function focusNode(id, caretAtEnd = true) {
  focusAfterRender = { id, caretAtEnd };
}

function badgeText(node) {
  const parts = [];
  if (node.hasChildren) {
    parts.push(`${node.ownPomodoros} (${node.totalPomodoros})`);
  } else if (node.totalPomodoros) {
    parts.push(String(node.totalPomodoros));
  }
  if (node.totalEstimate) parts.push(`/${node.totalEstimate}`);
  if (node.hasChildren && node.childCount) parts.push(`· ${node.childDone}/${node.childCount}`);
  return parts.join(' ');
}

function taskName(title) {
  const name = String(title ?? '').trim();
  return name || 'Untitled task';
}

function badgeLabel(node) {
  const parts = [];
  const totalPomodoros = Number(node.totalPomodoros) || 0;
  const totalEstimate = Number(node.totalEstimate) || 0;

  if (node.hasChildren) {
    const own = Number(node.ownPomodoros) || 0;
    parts.push(`${own} pomodoro${own === 1 ? '' : 's'} on this task`);
    parts.push(`${totalPomodoros} including subtasks`);
  } else if (totalPomodoros) {
    parts.push(`${totalPomodoros} pomodoro${totalPomodoros === 1 ? '' : 's'}`);
  }
  if (totalEstimate) {
    parts.push(`estimated ${totalEstimate} pomodoro${totalEstimate === 1 ? '' : 's'}`);
  }
  if (node.hasChildren && node.childCount) {
    parts.push(`${node.childDone} of ${node.childCount} subtasks complete`);
  }
  return parts.join('; ');
}

function buildNode(node, selected) {
  const name = taskName(node.title);
  const inSession = selected.has(node.id);
  const row = document.createElement('div');
  row.className = 'node';
  row.dataset.id = node.id;
  row.dataset.depth = String(node.depth);
  row.dataset.kind = node.hasChildren ? 'branch' : 'leaf';
  row.dataset.done = String(Boolean(node.done));
  row.dataset.collapsed = String(Boolean(node.collapsed));
  row.dataset.inSession = String(inSession);
  row.style.paddingLeft = `${node.depth * 22}px`;
  row.classList.add(node.hasChildren ? 'branch' : 'leaf');
  if (node.done) row.classList.add('done');
  if (node.collapsed) row.classList.add('collapsed');
  if (inSession) row.classList.add('in-session', 'selected');
  row.setAttribute('role', 'treeitem');
  row.setAttribute('aria-level', String(node.depth + 1));
  row.setAttribute('aria-label', `Task: ${name}`);
  if (node.hasChildren) row.setAttribute('aria-expanded', String(!node.collapsed));

  const twist = document.createElement('button');
  twist.className = `twist${node.hasChildren ? '' : ' leaf'}`;
  twist.type = 'button';
  twist.dataset.action = 'toggle-collapse';
  twist.textContent = node.collapsed ? '▶' : '▼';
  twist.title = node.collapsed ? 'Expand' : 'Collapse';
  if (node.hasChildren) {
    twist.setAttribute('aria-label', `${node.collapsed ? 'Expand' : 'Collapse'} ${name}`);
    twist.addEventListener('click', () => send('TASK_TOGGLE_COLLAPSED', { id: node.id }));
  } else {
    twist.setAttribute('aria-hidden', 'true');
    twist.tabIndex = -1;
  }
  row.append(twist);

  const check = document.createElement('button');
  check.className = 'check';
  check.type = 'button';
  check.dataset.action = 'toggle-done';
  check.textContent = '✓';
  check.title = node.done ? 'Mark not done' : 'Mark done';
  check.setAttribute('aria-label', node.done ? `Mark ${name} not done` : `Mark ${name} done`);
  check.setAttribute('aria-pressed', String(node.done));
  check.addEventListener('click', () => send('TASK_TOGGLE_DONE', { id: node.id, done: !node.done }));
  row.append(check);

  const title = document.createElement('input');
  title.className = 'title';
  title.dataset.action = 'rename';
  title.setAttribute('aria-label', `Task title: ${name}`);
  title.value = node.title;
  title.maxLength = 200;
  title.spellcheck = false;
  title.addEventListener('input', () => {
    const currentName = taskName(title.value);
    title.setAttribute('aria-label', `Task title: ${currentName}`);
    row.setAttribute('aria-label', `Task: ${currentName}`);
  });
  title.addEventListener('change', () => send('TASK_RENAME', { id: node.id, title: title.value }));
  title.addEventListener('blur', () => {
    if (title.value !== node.title) send('TASK_RENAME', { id: node.id, title: title.value });
  });
  title.addEventListener('keydown', (e) => onTitleKey(e, node, title));
  row.append(title);

  const badge = document.createElement('span');
  badge.className = 'badge';
  badge.dataset.role = 'pomodoro-summary';
  badge.dataset.ownPomodoros = String(Number(node.ownPomodoros) || 0);
  badge.dataset.totalPomodoros = String(Number(node.totalPomodoros) || 0);
  badge.dataset.totalEstimate = String(Number(node.totalEstimate) || 0);
  badge.dataset.childDone = String(Number(node.childDone) || 0);
  badge.dataset.childCount = String(Number(node.childCount) || 0);
  const badgeValue = badgeText(node);
  const badgeDescription = badgeLabel(node);
  badge.textContent = badgeValue;
  badge.title = 'Pomodoros: own (including subtasks)';
  if (badgeDescription) badge.setAttribute('aria-label', badgeDescription);
  else badge.setAttribute('aria-hidden', 'true');
  row.append(badge);

  const sess = document.createElement('button');
  sess.className = `sess${inSession ? ' on' : ''}`;
  sess.type = 'button';
  sess.dataset.action = 'toggle-session';
  sess.title = inSession ? 'Remove from this session' : 'Add to this session';
  sess.setAttribute('aria-label', `${inSession ? 'Remove' : 'Add'} ${name} ${inSession ? 'from' : 'to'} this session`);
  sess.setAttribute('aria-pressed', String(inSession));
  sess.addEventListener('click', () => send('SESSION_TOGGLE', { id: node.id }));
  row.append(sess);

  const addChild = document.createElement('button');
  addChild.className = 'add-child';
  addChild.type = 'button';
  addChild.dataset.action = 'add-subtask';
  addChild.textContent = '+';
  addChild.title = `Add a subtask to ${name}`;
  addChild.setAttribute('aria-label', `Add a subtask to ${name}`);
  addChild.addEventListener('click', () => send('TASK_ADD', { title: 'New subtask', parentId: node.id }));
  row.append(addChild);

  const del = document.createElement('button');
  del.className = 'del';
  del.type = 'button';
  del.dataset.action = 'delete-task';
  del.textContent = '×';
  del.title = node.hasChildren ? 'Delete task and its subtasks' : 'Delete task';
  del.setAttribute('aria-label', `${del.title}: ${name}`);
  del.addEventListener('click', () => send('TASK_DELETE', { id: node.id }));
  row.append(del);

  return row;
}

function onTitleKey(e, node, input) {
  if (e.key === 'Tab') {
    e.preventDefault();
    if (input.value !== node.title) send('TASK_RENAME', { id: node.id, title: input.value });
    focusNode(node.id);
    send(e.shiftKey ? 'TASK_OUTDENT' : 'TASK_INDENT', { id: node.id });
    return;
  }
  if (e.key === 'Enter') {
    e.preventDefault();
    if (input.value !== node.title) send('TASK_RENAME', { id: node.id, title: input.value });
    input.blur();
    return;
  }
  if (e.key === 'Escape') {
    input.value = node.title;
    input.blur();
    return;
  }
  if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    e.preventDefault();
    focusNode(node.id);
    send('TASK_MOVE', { id: node.id, delta: e.key === 'ArrowUp' ? -1 : 1 });
  }
}

export function render(container, nodes, selectedIds, focusId = null) {
  // Preserve focus and caret across the full re-render that follows every state push.
  const active = document.activeElement;
  const activeId = active?.classList?.contains('title') ? active.closest('.node')?.dataset.id : null;
  const caret = activeId ? active.selectionStart : null;
  const scroll = container.scrollTop;

  const selected = new Set(selectedIds ?? []);
  container.dataset.empty = String(nodes.length === 0);
  container.replaceChildren();
  if (!nodes.length) {
    const empty = document.createElement('p');
    empty.id = 'tree-hint';
    empty.dataset.state = 'empty';
    empty.setAttribute('role', 'status');
    empty.textContent = 'No tasks yet. Add one below, then click ◯ to put it in this session.';
    container.append(empty);
    return;
  }
  for (const node of nodes) container.append(buildNode(node, selected));

  container.scrollTop = scroll;
  const target = focusAfterRender?.id ?? focusId ?? activeId;
  if (target) {
    const input = container.querySelector(`.node[data-id="${target}"] .title`);
    if (input) {
      input.focus();
      const pos = focusAfterRender ? input.value.length : (caret ?? input.value.length);
      try {
        input.setSelectionRange(pos, pos);
      } catch {
        /* input may not support selection in some states */
      }
    }
  }
  focusAfterRender = null;
}
