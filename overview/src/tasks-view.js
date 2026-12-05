const TASK_EVENT_TIME = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium', timeStyle: 'short',
});

function useStudyDayForTasks(timeZone) {
  const [day, setDay] = React.useState(() => studyDayForTasks(Date.now(), timeZone));
  React.useEffect(() => {
    const update = () => setDay(studyDayForTasks(Date.now(), timeZone));
    update();
    const timer = setInterval(update, 60_000);
    return () => clearInterval(timer);
  }, [timeZone]);
  return day;
}

function TaskEventAccess({ id, useSessionAccess, report }) {
  const allowed = useSessionAccess(id, 'session/events');
  React.useLayoutEffect(() => {
    report(id, allowed);
    return () => report(id, null);
  }, [id, allowed, report]);
  return null;
}

function OpenTaskSession({ session, t, useSessionAccess, openSession }) {
  const canOpen = useSessionAccess(session.id, 'session/follow');
  if (session.archived || !canOpen) {
    return h('span', { className: 'dstg-meta' }, t(session.archived ? 'archivedCannotOpen' : 'notOpenable'));
  }
  return h('button', {
    type: 'button', className: 'dstg-comms-action',
    onClick: () => openSession(session.id), 'aria-label': t('openSession', { title: session.title }),
  }, t('taskOpenSession'));
}

function TaskSnapshot({ row, sessions, t, readEvents, onConnectionReset, openSession, useSessionAccess }) {
  const [access, setAccess] = React.useState({});
  const [result, setResult] = React.useState(null);
  const report = React.useCallback((id, value) => setAccess(current =>
    current[id] === value ? current : { ...current, [id]: value }), []);
  const ready = sessions.every(session => typeof access[session.id] === 'boolean');
  const denied = sessions.some(session => access[session.id] === false);
  const authorized = sessions.filter(session => access[session.id] === true);
  const idsKey = JSON.stringify(authorized.map(session => session.id));
  const { version } = row.task;
  const { index } = row;
  const canSearch = Boolean(version && readEvents);

  React.useEffect(() => {
    if (!ready || !canSearch || idsKey === '[]') return;
    const request = new AbortController();
    const unsubscribe = onConnectionReset(() => {
      request.abort();
      setResult({ idsKey, value: { status: 'reset' } });
    });
    setResult(null);
    void locateWeeklyTask(readEvents, JSON.parse(idsKey), version, index, request.signal).then(value => {
      if (!request.signal.aborted) setResult({ idsKey, value });
    }, () => {
      if (!request.signal.aborted) setResult({ idsKey, value: { status: 'missing', failed: true } });
    });
    return () => { request.abort(); unsubscribe(); };
  }, [canSearch, idsKey, index, onConnectionReset, readEvents, ready, version]);

  const match = result?.idsKey === idsKey ? result.value : null;
  const matchedSession = ready && match?.status === 'found' && authorized.find(session => session.id === match.sessionId);
  const timestamp = matchedSession ? new Date(match.time) : null;
  const recordedAt = timestamp && Number.isFinite(timestamp.getTime());
  let messages;
  if (!version) messages = ['taskSnapshotNeedsSource'];
  else if (!readEvents) messages = ['taskSnapshotUnavailable'];
  else if (!sessions.length) messages = ['taskSnapshotNoSessions'];
  else if (!ready) messages = ['taskSnapshotLoading'];
  else if (!authorized.length) messages = ['taskSnapshotDenied'];
  else if (!match) messages = ['taskSnapshotLoading'];
  else if (match.status === 'reset') messages = ['taskSnapshotReset'];
  else if (!matchedSession) {
    messages = [];
    if (match.limited) messages.push('taskSnapshotLimited');
    if (denied || match.denied) messages.push('taskSnapshotDenied');
    if (match.failed) messages.push('taskSnapshotFailed');
    if (!messages.length) messages.push('taskSnapshotMissing');
  }

  return h(React.Fragment, null,
    canSearch && sessions.map(session => h(TaskEventAccess, { key: session.id, id: session.id, useSessionAccess, report })),
    matchedSession && h('div', { className: 'dstg-task-attribution' },
      h('span', null, t('taskSnapshotFound')),
      h('strong', null, matchedSession.title),
      recordedAt && h('time', { dateTime: timestamp.toISOString() }, TASK_EVENT_TIME.format(timestamp)),
      h('span', null, t('taskEventSeq', { seq: match.seq })),
      h(OpenTaskSession, { session: matchedSession, t, useSessionAccess, openSession }),
    ),
    messages && h('p', { className: 'dstg-task-note', role: 'status' }, messages.map(key => t(key)).join(' ')),
  );
}

function TaskDetails({ row, sessions, t, ...snapshotProps }) {
  const { task, item, archiveDate } = row;
  const lead = React.useRef(null);
  React.useLayoutEffect(() => {
    lead.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, []);

  return h('div', { className: 'dstg-task-detail', id: `${PANEL}:task-detail` },
    item.description && h('p', { ref: lead, className: 'dstg-task-description' }, item.description),
    h('div', { className: 'dstg-task-evidence', ref: item.description ? undefined : lead },
      h('div', { className: 'dstg-task-attribution' },
        h('span', { title: task.path }, t('taskSourceLine', { source: task.source, line: item.line })),
        task.date && h('time', { dateTime: task.date }, t('taskIssued', { date: task.date })),
        task.basis && h('time', { dateTime: task.basis }, t('commsBasis', { date: task.basis })),
        archiveDate && h('time', { dateTime: archiveDate }, t('taskArchive', { date: archiveDate })),
      ),
      task.pending ? h('p', { className: 'dstg-task-note', role: 'status' }, t('commsUpdating'))
        : h(TaskSnapshot, { row, sessions, t, ...snapshotProps }),
    ),
  );
}

function WeeklyTaskRow({ row, active, onToggle, sessions, t, folders, ...snapshotProps }) {
  const { task, item, freshness } = row;
  const summary = item ? item.label : t('commsTaskCount', { checked: task.checked, total: task.total });
  const action = t(active ? 'taskCloseContext' : 'taskLocate');
  return h('li', { className: 'dstg-comms-row dstg-task-entry', 'data-active': active || undefined },
    h('div', { className: 'dstg-task-row' },
      task.date ? h('time', { dateTime: task.date, title: t('taskIssued', { date: task.date }) }, task.date.slice(5))
        : h('span', { className: 'dstg-meta', title: t('commsUndated') }, '—'),
      h('span', { className: 'dstg-task-subject' }, folders[task.subject]),
      h('span', { className: 'dstg-task-summary', title: active ? undefined : summary }, summary),
      h('span', { className: 'dstg-task-states' },
        item && h('span', { className: 'dstg-task-state', 'data-state': item.checked ? 'checked' : 'open' },
          t(item.checked ? 'taskChecked' : 'taskOpen')),
        freshness !== 'current' && h('span', { className: 'dstg-task-state', 'data-state': freshness }, t(`task-${freshness}`)),
      ),
      item && h('button', {
        type: 'button', className: 'dstg-comms-action dstg-task-locate',
        'aria-label': `${action} · ${summary}`,
        'aria-expanded': active, 'aria-controls': active ? `${PANEL}:task-detail` : undefined,
        onClick: () => onToggle(row),
      }, action),
    ),
    active && h(TaskDetails, { row, sessions, t, ...snapshotProps }),
  );
}

function WeeklyTaskList({ rows, expanded, listId, sessionsBySubject, t, folders, ...snapshotProps }) {
  const [selected, setSelected] = React.useState(null);
  const visible = expanded ? rows : rows.slice(0, 3);
  const current = visible.find(row => row.id === selected?.id && row.task.version === selected.version
    && (row.task.version || row.item?.raw === selected.raw));
  function toggle(row) {
    setSelected(current?.id === row.id ? null : { id: row.id, version: row.task.version, raw: row.item.raw });
  }
  return h('ul', {
    className: 'dstg-comms-list dstg-tasks', id: listId, hidden: !visible.length,
    'data-expanded': expanded || undefined, 'data-detail-open': Boolean(current) || undefined,
    tabIndex: expanded ? 0 : undefined, 'aria-labelledby': `${PANEL}:coordination-title`,
  }, visible.map(row => h(WeeklyTaskRow, {
    key: row.id, row, active: current?.id === row.id, onToggle: toggle,
    sessions: sessionsBySubject[row.task.subject] ?? [], t, folders, ...snapshotProps,
  })));
}
