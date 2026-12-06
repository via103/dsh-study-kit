function ConversationTaskEntry({ useBindings, refreshBindings, sessionId, useSessions, useWorkspaces, useSessionAccess, ...props }) {
  const presetId = useSessions(snapshot => {
    const row = snapshot.byId?.[sessionId];
    return row?.origin === 'subagent' ? undefined : row?.projectionValues?.agentPreset;
  });
  const { bindings } = useBindings();
  React.useEffect(() => { if (presetId) void refreshBindings(); }, [presetId, sessionId, refreshBindings]);
  const subject = useWorkspaces(snapshot => taskSubjectForSession(snapshot, sessionId, presetId, bindings));
  const canRead = useSessionAccess(sessionId, 'workspaceFiles/read');
  if (!subject || !canRead || !props.readStudyFile) return null;
  return h(ConversationTaskPopover, {
    ...props, key: `${bindings.revision}:${sessionId}:${subject}`, bindings, sessionId, subject, useSessionAccess,
  });
}

function ConversationTaskPopover({ bindings, subject, sessionId, t, useSessionAccess, useResource, readStudyFile }) {
  const files = React.useMemo(() => coordinationSources(subject, bindings.studyRoot, studyFolders(bindings), bindings.subjects)
    .filter(spec => spec.kind === 'task' || spec.kind === 'feedback')
    .map(spec => {
      const bounded = spec.kind === 'feedback' ? { ...spec, limit: Math.min(8, spec.limit) } : spec;
      return { ...bounded, specs: [bounded] };
    }), [subject, bindings]);
  const [results, setResults] = React.useState({});
  const [open, setOpen] = React.useState(false);
  const [revision, setRevision] = React.useState(0);
  const day = useStudyDayForTasks(bindings.timeZone);
  const popoverRef = React.useRef(null);
  const id = React.useId();
  const anchor = `--dstg-task-${id.replace(/[^\w-]/g, '')}`;
  const publish = React.useCallback((kind, result) => {
    setResults(current => {
      const previous = current[kind];
      if (previous === result || (previous?.status === 'loading' && result.status === 'loading')) return current;
      const entries = result.status === 'loading' ? previous?.entries ?? [] : result.entries;
      return { ...current, [kind]: { ...result, entries } };
    });
  }, []);

  React.useEffect(() => {
    const popover = popoverRef.current;
    function onToggle(event) {
      const expanded = event.newState === 'open';
      setOpen(expanded);
      if (expanded) setRevision(value => value + 1);
    }
    popover.addEventListener('toggle', onToggle);
    return () => popover.removeEventListener('toggle', onToggle);
  }, []);

  const task = results.task?.entries[0];
  const archive = results.feedback?.entries[0];
  const loading = files.some(file => !results[file.kind] || results[file.kind].status === 'loading');
  const unavailable = files.some(file => results[file.kind]?.status === 'unavailable');
  const entries = [task, archive].filter(Boolean);
  const rows = weeklyTaskRows(entries, 'pending', day);
  const freshness = task && weeklyTaskFreshness(task, archive?.date, day);
  const count = !loading && !unavailable && freshness === 'current' && (task.total > 0 || task.noTask)
    ? task.total - task.checked : null;
  const label = t(count == null ? 'studyView-pending' : 'headerTaskLabel', { count });

  return h(React.Fragment, null,
    h('style', null, headerStyles),
    files.map(file => h(ReadableCoordinationFile, {
      key: file.kind, file, sessionId, readKey: file.kind, useResource, useSessionAccess, readStudyFile, revision, publish,
    })),
    h('button', {
      className: 'dstg-header-task-trigger', type: 'button', title: label,
      'aria-label': label, 'aria-haspopup': 'dialog', 'aria-expanded': open, 'aria-controls': id,
      popoverTarget: id, style: { anchorName: anchor },
    },
      h('span', { className: 'dstg-header-task-icon', 'aria-hidden': true }, h('span'), h('span'), h('span')),
      h('span', { className: 'dstg-header-task-label' }, t('studyView-pending')),
      count != null && h('span', { className: 'dstg-header-task-count' }, count),
    ),
    h('section', {
      id, ref: popoverRef, className: 'dstg-header-task-popover', popover: 'auto',
      role: 'dialog', 'aria-labelledby': `${id}-title`, style: { positionAnchor: anchor },
    },
      h('header', { className: 'dstg-header-task-head' },
        h('h2', { id: `${id}-title` }, t('headerTaskTitle', { subject: bindings.subjects[subject].folder })),
        h('button', {
          className: 'dstg-header-task-dismiss', type: 'button', 'aria-label': t('close'),
          onClick: () => popoverRef.current?.hidePopover(),
        }, '×'),
      ),
      open && h(ConversationTaskContents, { rows, task, freshness, loading, unavailable, t }),
    ),
  );
}

function ConversationTaskContents({ rows, task, freshness, loading, unavailable, t }) {
  let status;
  if (loading) status = task ? 'headerTaskUpdating' : 'headerTaskLoading';
  else if (unavailable) status = task ? 'headerTaskPartial' : 'headerTaskUnavailable';
  else if (task?.partial) status = 'taskPartial';
  else if (!task) status = 'headerTaskMissing';
  else if (!rows.length && !task.noTask) status = 'taskEmpty-pending';

  const noTaskLabel = !loading && freshness === 'current' ? 'headerTaskNone' : 'headerTaskPreviousNone';
  return h('div', { className: 'dstg-header-task-body' },
    task && h('div', { className: 'dstg-header-task-meta' },
      task.date && h('time', { dateTime: task.date }, t('taskIssued', { date: task.date })),
      !loading && freshness !== 'current' && h('span', { className: 'dstg-header-task-state' }, t(`task-${freshness}`)),
    ),
    task?.noTask && h(React.Fragment, null,
      h('p', { className: 'dstg-header-task-empty' }, t(noTaskLabel)),
      task.noTaskNote && h('p', { className: 'dstg-header-task-description' }, task.noTaskNote),
      h('p', { className: 'dstg-header-task-source' }, t('commsSource', { source: task.source })),
    ),
    rows.length > 0 && h('ul', { className: 'dstg-header-task-list' }, rows.map(row =>
      h('li', { key: row.id }, h(ConversationTaskRow, { row, t })),
    )),
    status && h('p', { className: 'dstg-header-task-status', role: 'status' }, t(status)),
  );
}

function ConversationTaskRow({ row, t }) {
  const { task, item } = row;
  if (!item) {
    return h('p', { className: 'dstg-header-task-empty' }, t('commsTaskCount', {
      checked: task.checked, total: task.total,
    }));
  }
  return h('details', { key: `${task.date}:${item.raw}` },
    h('summary', null, item.label),
    item.description && h('p', { className: 'dstg-header-task-description' }, item.description),
    h('p', { className: 'dstg-header-task-source' }, t('taskSourceLine', { source: task.source, line: item.line })),
  );
}
