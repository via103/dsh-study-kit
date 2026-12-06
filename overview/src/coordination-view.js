const NO_FILE_RESOURCE = { status: 'none' };
const useUnobservedStudyFile = () => NO_FILE_RESOURCE;
const PENDING_COORDINATION_FILE = { status: 'loading', entries: [] };
const UNAVAILABLE_COORDINATION_FILE = { status: 'unavailable', entries: [] };

function studyFileAddress(sessionId, path) {
  const encoded = path.split('/').map(part => encodeURIComponent(part).replace(/%3A/gi, ':')).join('/');
  return `dsh-resource://file/session/${encodeURIComponent(sessionId)}/${encoded}`;
}

function WatchedCoordinationFile({ file, sessionId, readKey, useResource, readStudyFile, revision, publish }) {
  const resource = useResource(studyFileAddress(sessionId, file.path));
  const version = resource.value?.version;
  const failureCode = resource.status === 'failed' ? resource.failure?.code : undefined;
  const waitingForFile = resource.status === 'loading';

  React.useEffect(() => {
    if (revision === 0 && failureCode === 'workspace-file/not-found') {
      publish(readKey, { status: 'ready', entries: [] });
      return;
    }
    publish(readKey, PENDING_COORDINATION_FILE);
    if (revision === 0 && waitingForFile) return;

    const request = new AbortController();
    const load = async () => {
      try {
        const result = await readStudyFile(sessionId, file.path, file.limit, request.signal);
        if (request.signal.aborted) return;
        if (!result.ok) {
          const status = result.error.code === 'workspace-file/not-found' ? 'ready' : 'unavailable';
          publish(readKey, { status, entries: [] });
          return;
        }
        const lines = result.value.text.split('\n');
        const entries = file.specs.flatMap(spec => parseCoordinationDocument(spec, {
          text: lines.slice(0, spec.limit).join('\n'),
          eof: result.value.eof && lines.length <= spec.limit,
        }));
        publish(readKey, { status: 'ready', entries });
      } catch {
        if (!request.signal.aborted) publish(readKey, UNAVAILABLE_COORDINATION_FILE);
      }
    };
    void load();
    return () => request.abort();
  }, [file, sessionId, readKey, readStudyFile, publish, waitingForFile, version, failureCode, revision]);
  return null;
}

function ReadableCoordinationFile({ useSessionAccess, useResource, ...props }) {
  const { sessionId, readKey, publish } = props;
  const canRead = useSessionAccess(sessionId, 'workspaceFiles/read');
  const canStat = useSessionAccess(sessionId, 'workspaceFiles/stat');
  const canWatch = useSessionAccess(sessionId, 'workspaceFiles/changes');
  const observe = canStat && canWatch && Boolean(useResource);

  React.useLayoutEffect(() => {
    if (!canRead) publish(readKey, UNAVAILABLE_COORDINATION_FILE);
  }, [canRead, readKey, publish]);

  return canRead && h(WatchedCoordinationFile, {
    ...props, key: observe ? 'watch' : 'read', useResource: observe ? useResource : useUnobservedStudyFile,
  });
}

function StudyFileReaderChoice({ owner, candidates, index = 0, useSessionAccess, selectReader }) {
  const session = candidates[index];
  return session ? h(StudyFileReaderCandidate, {
    key: session.id, session, owner, candidates, index, useSessionAccess, selectReader,
  }) : null;
}

function StudyFileReaderCandidate({ session, owner, candidates, index, useSessionAccess, selectReader }) {
  const allowed = useSessionAccess(session.id, 'workspaceFiles/read');
  React.useLayoutEffect(() => {
    if (!allowed) return;
    selectReader(owner, session.id, true);
    return () => selectReader(owner, session.id, false);
  }, [allowed, owner, session.id, selectReader]);

  return allowed ? null : h(StudyFileReaderChoice, {
    owner, candidates, index: index + 1, useSessionAccess, selectReader,
  });
}

function coordinationFileReads(selection, root, folders, subjects) {
  const files = new Map();
  for (const spec of coordinationSources(selection, root, folders, subjects)) {
    let file = files.get(spec.path);
    if (!file) {
      file = { path: spec.path, owner: spec.owner, limit: spec.limit, specs: [] };
      files.set(spec.path, file);
    }
    file.limit = Math.max(file.limit, spec.limit);
    file.specs.push(spec);
  }
  return Array.from(files.values());
}

function coordinationPresentation(entry, t, folders) {
  const subject = folders[entry.subject];
  const planning = t('planning');
  const kind = t(`comms-${entry.kind}`);
  if (entry.kind === 'task') {
    const status = entry.partial ? t('commsPartialList') : entry.total
      ? t('commsTaskCount', { checked: entry.checked, total: entry.total }) : entry.preview ? '' : t('commsNoTaskItems');
    return { kind, from: planning, to: subject, summary: [status, entry.preview].filter(Boolean).join(' · ') };
  }
  if (entry.kind === 'feedback') {
    return { kind, from: subject, to: planning, summary: entry.preview || t('commsArchiveUpdated') };
  }
  if (entry.kind === 'guideline') {
    return { kind, from: t('operations'), to: subject || t('tutoring'), summary: entry.preview };
  }
  if (entry.kind === 'receipt') {
    return { kind, from: entry.from, to: subject, summary: t('commsReceiptCount', { count: entry.count }) };
  }
  return { kind, from: planning, to: t('commsTeam'), summary: entry.preview };
}

function CoordinationRow({ entry, t, folders, expanded }) {
  const { kind, from, to, summary } = coordinationPresentation(entry, t, folders);
  const direction = `${from} → ${to}`;
  const description = `${kind} · ${summary}`;
  const dateNote = entry.kind === 'feedback' ? t('commsArchiveDate')
    : entry.kind === 'receipt' ? t('commsHandoffDate') : '';
  const dateTitle = dateNote ? `${dateNote} ${entry.date}` : entry.date;
  return h('li', { className: 'dstg-comms-row' },
    h('div', { className: 'dstg-comms-line' },
      entry.date ? h('time', { dateTime: entry.date, title: dateTitle }, expanded ? entry.date : entry.date.slice(5))
        : h('span', { className: 'dstg-comms-date' }, expanded ? t('commsUndated') : '—'),
      h('span', { className: 'dstg-comms-direction', title: direction }, direction),
      h('span', { className: 'dstg-comms-message', title: description }, description),
    ),
    expanded && h('div', { className: 'dstg-comms-evidence' },
      entry.excerpts?.length > 0 && h('ul', null, entry.excerpts.map((line, i) => h('li', { key: i }, line))),
      h('span', { className: 'dstg-comms-source', title: entry.path }, t('commsSource', { source: entry.source })),
      dateNote && entry.date && h('span', null, dateNote),
      entry.basis && h('time', { dateTime: entry.basis }, t('commsBasis', { date: entry.basis })),
    ),
  );
}

function CoordinationPanel({
  bindings, selection, sessionsBySubject, title, t, state, preferredView, onViewChange,
  useSessionAccess, useResource, readStudyFile, readEvents, onConnectionReset, openSession,
}) {
  const folders = React.useMemo(() => studyFolders(bindings), [bindings]);
  const files = React.useMemo(() => coordinationFileReads(selection, bindings.studyRoot, folders, bindings.subjects), [selection, bindings, folders]);
  const owners = React.useMemo(() => Array.from(new Set(files.map(file => file.owner))), [files]);
  const [readers, setReaders] = React.useState({});
  const selectReader = React.useCallback((owner, id, allowed) => {
    setReaders(current => {
      if (allowed && current[owner] !== id) return { ...current, [owner]: id };
      if (!allowed && current[owner] === id) return { ...current, [owner]: undefined };
      return current;
    });
  }, []);
  const hasTaskView = files.some(file => file.specs.some(spec => spec.kind === 'task'));
  const view = hasTaskView ? preferredView : 'comms';
  const day = useStudyDayForTasks(bindings.timeZone);
  const [results, setResults] = React.useState({});
  const [expandedView, setExpandedView] = React.useState(null);
  const expanded = expandedView === view;
  const [revision, setRevision] = React.useState(0);
  const publish = React.useCallback((key, result) => setResults(previous => {
    const current = previous[key];
    if (current === result || (current?.status === 'loading' && result.status === 'loading')) return previous;
    const entries = result.status === 'loading' ? current?.entries ?? [] : result.entries;
    return { ...previous, [key]: { ...result, entries } };
  }), []);
  const active = state === 'ready';
  const requests = files.map(file => {
    const selected = readers[file.owner];
    const sessionId = sessionsBySubject[file.owner]?.some(session => session.id === selected) ? selected : undefined;
    return { file, sessionId, readKey: `${file.path}\n${sessionId ?? ''}` };
  });
  const loaded = active ? requests.map(({ readKey, sessionId }) =>
    sessionId ? results[readKey] ?? PENDING_COORDINATION_FILE : UNAVAILABLE_COORDINATION_FILE) : [];
  const pending = state === 'loading' || loaded.some(result => result.status === 'loading');
  const degraded = state === 'unavailable' || loaded.some(result => result.status === 'unavailable');
  const entries = loaded.flatMap(result => result.status === 'loading'
    ? result.entries.map(entry => ({ ...entry, pending: true })) : result.entries)
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || a.id.localeCompare(b.id));
  const taskView = view !== 'comms';
  const tasks = taskView ? weeklyTaskRows(entries, view, day) : [];
  const count = taskView ? tasks.length : entries.length;
  const partial = taskView && entries.some(entry => entry.kind === 'task' && entry.partial);
  const visible = !taskView && (expanded ? entries : coordinationPreview(entries, selection));
  const empty = taskView ? `taskEmpty-${view}` : 'commsEmpty';
  const statusKey = pending ? (count ? 'commsUpdating' : 'commsLoading')
    : degraded ? (count ? 'commsPartial' : 'commsUnavailable')
    : partial ? 'taskPartial' : !count && empty;
  const canRefresh = active && requests.some(request => request.sessionId);
  const listId = `${PANEL}:coordination-list`;

  return h('section', {
    className: 'dstg-panel dstg-comms', id: `${PANEL}:coordination`, tabIndex: -1,
    'aria-labelledby': `${PANEL}:coordination-title`,
  },
    active && owners.map(owner => {
      const sessions = sessionsBySubject[owner] ?? [];
      const candidates = [...sessions.filter(session => !session.archived), ...sessions.filter(session => session.archived)];
      return h(StudyFileReaderChoice, { key: owner, owner, candidates, useSessionAccess, selectReader });
    }),
    active && requests.map(({ file, sessionId, readKey }) => sessionId && h(ReadableCoordinationFile, {
      key: readKey, readKey, file, sessionId, useResource, useSessionAccess, readStudyFile, revision, publish,
    })),
    h('header', { className: 'dstg-comms-header' },
      hasTaskView
        ? h('h2', { id: `${PANEL}:coordination-title`, tabIndex: -1, className: 'dstg-study-heading' }, t('studyViews'))
        : h('h2', { id: `${PANEL}:coordination-title`, tabIndex: -1 }, t('commsTitle')),
      hasTaskView && h('div', { className: 'dstg-study-views', role: 'group', 'aria-label': t('studyViews') },
        ['pending', 'recent', 'comms'].map(id => h('button', {
          key: id, type: 'button', 'aria-pressed': id === view, 'aria-controls': listId,
          onClick: () => { if (id !== view) { setExpandedView(null); onViewChange(id); } },
        }, t(`studyView-${id}`))),
      ),
      h('span', { className: 'dstg-comms-scope' }, title),
      (count > 3 || (!taskView && count > 0)) && h('button', {
        className: 'dstg-comms-action', type: 'button', 'aria-expanded': expanded, 'aria-controls': listId,
        onClick: () => setExpandedView(expanded ? null : view),
      }, t(expanded ? 'commsCollapse' : 'commsExpand', { count })),
      canRefresh && h('button', {
        className: 'dstg-comms-action', type: 'button', onClick: () => setRevision(value => value + 1),
      }, t('commsRefresh')),
    ),
    taskView ? h(WeeklyTaskList, {
      key: view, rows: tasks, expanded, listId, sessionsBySubject, t, folders,
      useSessionAccess, readEvents, onConnectionReset, openSession,
    }) : h('ul', {
      className: 'dstg-comms-list', id: listId, hidden: !count,
      'data-expanded': expanded || undefined, tabIndex: expanded ? 0 : undefined,
      'aria-labelledby': `${PANEL}:coordination-title`,
    }, visible.map(entry => h(CoordinationRow, { key: entry.id, entry, t, folders, expanded }))),
    statusKey && h('p', { className: 'dstg-comms-status', role: 'status' }, t(statusKey)),
  );
}
