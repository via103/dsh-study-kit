const React = require('react');
const h = React.createElement;
const PANEL = `${PACKAGE}:overview`;
const NS = `${PACKAGE}:messages`;
const EMPTY_ROSTER = { status: 'loading', rows: [] };
const wholeSnapshot = snapshot => snapshot;

function studyConnections(groups, hasOperations) {
  return [
    { from: 'planning', to: 'tutoring' },
    ...(hasOperations ? [{ from: 'operations', to: 'tutoring' }] : []),
    ...groups.map(group => ({ from: 'tutoring', to: group.id })),
  ];
}

function BookIcon({ size = 22 }) {
  return h('svg', {
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.55, strokeLinecap: 'round',
    strokeLinejoin: 'round', 'aria-hidden': true, focusable: 'false',
  }, h('path', {
    d: 'M12 20c-2.4-1.8-5.2-2.3-8.5-1.7V5.4c3.3-.7 6.1-.1 8.5 1.7 2.4-1.8 5.2-2.4 8.5-1.7v12.9c-3.3-.6-6.1-.1-8.5 1.7Zm0-12.9V20M6.5 9.8c1 .1 1.9.4 2.8.8m5.4 0c.9-.4 1.8-.7 2.8-.8m-11 3.4c1 .1 1.9.4 2.8.8m5.4 0c.9-.4 1.8-.7 2.8-.8',
  }));
}

function SessionRow({ session, status, t, useSessionAccess, openSession }) {
  const allowed = useSessionAccess(session.id, 'session/follow');
  const canOpen = allowed && !session.archived;
  const motion = canOpen ? studySessionMotion(status) : undefined;
  const motionLabel = motion ? t(`graphStatus-${motion}`) : undefined;
  return h('li', { className: 'dstg-session' },
    h('button', {
      className: 'dstg-open', type: 'button', disabled: !canOpen, 'data-motion': motion,
      title: session.archived ? t('archivedCannotOpen') : allowed
        ? [session.title, motionLabel].filter(Boolean).join(' · ') : t('notOpenable'),
      'aria-label': t(canOpen ? 'openSession' : 'closedSession', { title: session.title }),
      'aria-description': motionLabel,
      onClick: () => { if (canOpen) openSession(session.id); },
    },
      h('span', { className: 'dstg-session-title' }, session.title),
      !canOpen && h('span', { className: 'dstg-meta' }, t(session.archived ? 'archived' : 'notOpenable')),
      canOpen && h('svg', {
        className: 'dstg-arrow', viewBox: '0 0 16 16', width: 16, height: 16,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, 'aria-hidden': true,
      }, h('path', { d: 'm6.5 4 4 4-4 4', strokeLinecap: 'round', strokeLinejoin: 'round' })),
    ),
  );
}

function groupTitle(group, t) {
  if (group.id === 'code-tutor' || group.id === 'python-tutor') {
    return `${group.folder} · ${group.preset?.name || t(group.id)}`;
  }
  return group.preset?.name || group.folder || t(group.id);
}

function PresetGroup({ group, statuses, t, useSessionAccess, openSession, known }) {
  const { preset, workspace, sessions } = group;
  const emptyMessage = !known ? 'sessionLinksPending'
    : !workspace ? 'workspaceNotRegistered' : 'noSessions';
  return h('div', { className: 'dstg-preset' },
    preset?.broken && h('p', { className: 'dstg-empty' }, t('presetBroken')),
    workspace && h('div', { className: 'dstg-workspace-title' },
      h('span', { className: 'dstg-meta' }, t('workspace')),
      h('span', { className: 'dstg-workspace-name', title: workspace.path }, workspace.title || workspace.path),
    ),
    known && sessions.length > 0
      ? h('ul', { className: 'dstg-sessions', 'aria-label': t('sessions') },
          sessions.map(session => h(SessionRow, {
            key: session.id, session, status: statuses?.get(session.id), t, useSessionAccess, openSession,
          })),
        )
      : h('p', { className: 'dstg-empty' }, t(emptyMessage)),
  );
}

function usePresetRoster(allowed, remote, onConnectionReset) {
  const [roster, setRoster] = React.useState(EMPTY_ROSTER);
  React.useEffect(() => {
    if (!allowed) {
      setRoster(EMPTY_ROSTER);
      return;
    }
    let requested = 0;
    const load = async () => {
      const request = ++requested;
      setRoster(EMPTY_ROSTER);
      try {
        const result = await remote.list();
        if (request === requested) {
          setRoster(result.ok
            ? { status: 'ready', rows: result.value.presets }
            : { status: 'error', rows: [] });
        }
      } catch {
        if (request === requested) setRoster({ status: 'error', rows: [] });
      }
    };
    const unsubscribe = onConnectionReset(load);
    void load();
    return () => { ++requested; unsubscribe(); };
  }, [allowed, remote, onConnectionReset]);
  return allowed ? roster : EMPTY_ROSTER;
}

function OverviewNode({ id, role, title, label = title, note, mark, count, countLabel, motionLabel, motion, selection, branch, onSelect, onHover, onFocusNode }) {
  const detail = [note, countLabel, motionLabel].filter(Boolean).join(' · ');
  return h('button', {
    className: 'dstg-node', type: 'button', 'data-role': role, 'data-graph-node': id,
    'data-branch': branch, 'data-motion': motion,
    'aria-label': title, 'aria-description': detail || undefined,
    title: detail ? `${title} · ${detail}` : title,
    'aria-pressed': selection === id, 'aria-controls': `${PANEL}:details ${PANEL}:coordination`,
    onClick: () => onSelect(id),
    onPointerEnter: event => { if (event.pointerType !== 'touch') onHover(id); },
    onPointerLeave: () => onHover(null),
    onFocus: event => { if (event.currentTarget.matches(':focus-visible')) onFocusNode(id); },
    onBlur: () => onFocusNode(null),
  },
    h('span', { className: 'dstg-mark', 'aria-hidden': true }, mark),
    h('span', { className: 'dstg-node-title' }, label),
    count !== undefined && h('span', { className: 'dstg-node-count', 'aria-hidden': true }, count),
  );
}

function touchesNode(edge, id) {
  return edge.from === id || edge.to === id;
}

function paintConnections(canvas, nodes, connections, activeNode, focusLayer = false) {
  const context = canvas.getContext('2d');
  const bounds = canvas.getBoundingClientRect();
  if (!context || !bounds.width || !bounds.height) return;

  const scale = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.ceil(bounds.width * scale);
  const height = Math.ceil(bounds.height * scale);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  context.setTransform(width / bounds.width, 0, 0, height / bounds.height, 0, 0);
  context.clearRect(0, 0, bounds.width, bounds.height);
  context.lineCap = 'round';

  const canvasStyle = window.getComputedStyle(canvas);
  const compact = canvasStyle.getPropertyValue('--dstg-compact-branches').trim() === '1';
  const neutral = canvasStyle.color;
  const mark = focusLayer ? nodes.get(activeNode)?.querySelector('.dstg-mark') : null;
  const focusColor = mark ? window.getComputedStyle(mark).color : neutral;
  context.strokeStyle = focusColor;
  context.fillStyle = focusColor;
  for (const edge of connections) {
    const hot = touchesNode(edge, activeNode);
    if (focusLayer && !hot) continue;
    const source = nodes.get(edge.from).getBoundingClientRect();
    const target = nodes.get(edge.to).getBoundingClientRect();
    const [start, controlA, controlB, end] = studyConnectionCurve(bounds, source, target, edge.from, edge.to, compact);

    context.beginPath();
    context.moveTo(...start);
    context.bezierCurveTo(...controlA, ...controlB, ...end);
    if (focusLayer) {
      context.globalAlpha = 0.18;
      context.lineWidth = 5;
      context.stroke();
    }
    context.globalAlpha = focusLayer ? 0.96 : hot ? 0.77 : 0.48;
    context.lineWidth = focusLayer ? 2.3 : hot ? 1.7 : 1.4;
    context.stroke();
    context.beginPath();
    context.arc(...end, focusLayer ? 2.7 : 1.8, 0, Math.PI * 2);
    context.fill();
  }
}

function RelationshipGraph({ groups, otherGroups, hasOperations, selection, known, motions, signals, t, onSelect }) {
  const connections = React.useMemo(() => studyConnections(groups, hasOperations), [groups, hasOperations]);
  const diagramRef = React.useRef(null);
  const stageRef = React.useRef(null);
  const canvasRef = React.useRef(null);
  const focusRef = React.useRef(null);
  const signalsRef = React.useRef(null);
  const lastPreview = React.useRef(null);
  useStudySignalCanvas(diagramRef, stageRef, signalsRef, signals);
  const [hovered, setHovered] = React.useState(null);
  const [focused, setFocused] = React.useState(null);
  const preview = focused ?? hovered;
  const branchNodes = new Set(preview === null ? [] : [preview]);
  for (const edge of connections) {
    if (touchesNode(edge, preview)) {
      branchNodes.add(edge.from);
      branchNodes.add(edge.to);
    }
  }

  React.useLayoutEffect(() => {
    const stage = stageRef.current;
    const nodes = new Map(Array.from(stage.querySelectorAll('[data-graph-node]'), node => [node.dataset.graphNode, node]));
    // Keep the last preview drawable while its canvas fades out.
    if (preview !== null) lastPreview.current = preview;
    const draw = () => {
      paintConnections(canvasRef.current, nodes, connections, selection);
      if (lastPreview.current !== null) {
        paintConnections(focusRef.current, nodes, connections, lastPreview.current, true);
      }
    };
    const resize = new ResizeObserver(draw);
    resize.observe(stage);
    for (const node of nodes.values()) resize.observe(node);
    const theme = new MutationObserver(draw);
    theme.observe(document.documentElement, { attributes: true });
    theme.observe(document.body, { attributes: true, attributeFilter: ['class', 'style', 'data-ds-dark-theme'] });
    const colorScheme = window.matchMedia('(prefers-color-scheme: dark)');
    colorScheme.addEventListener('change', draw);
    window.addEventListener('resize', draw);
    draw();
    return () => {
      resize.disconnect();
      theme.disconnect();
      colorScheme.removeEventListener('change', draw);
      window.removeEventListener('resize', draw);
    };
  }, [connections, selection, preview]);

  const interaction = { selection, onSelect, onHover: setHovered, onFocusNode: setFocused };
  function nodeAppearance(id) {
    const motion = motions.get(id);
    const branch = preview === null ? undefined : id === preview ? 'focus' : branchNodes.has(id) ? 'related' : 'muted';
    return { branch, motion, motionLabel: motion ? t(`graphStatus-${motion}`) : undefined };
  }
  const roleNode = id => h(OverviewNode, {
    ...interaction, ...nodeAppearance(id), id, role: id, title: t(id), note: t(`${id}Note`), mark: t(`${id}Mark`),
  });
  function groupNode(group, role) {
    const count = known ? group.sessions.length : undefined;
    const programming = group.id === 'code-tutor' || group.id === 'python-tutor';
    return h('li', { key: group.id, className: 'dstg-subject' },
      h(OverviewNode, {
        ...interaction, ...nodeAppearance(group.id), id: group.id, role, title: groupTitle(group, t),
        label: programming ? group.preset?.name || group.folder : undefined,
        mark: t(`${group.id}Mark`), count,
        countLabel: count !== undefined ? t('sessionCount', { count }) : undefined,
      }),
    );
  }
  return h('section', {
    className: 'dstg-panel dstg-graph', 'aria-labelledby': `${PANEL}:graph`, 'aria-describedby': `${PANEL}:relations`,
  },
    h('header', { className: 'dstg-panel-header' },
      h('h2', { id: `${PANEL}:graph` }, t('relationship')),
      h('p', { title: t('graphMotionHint') }, t('relationshipHint')),
    ),
    h('p', { id: `${PANEL}:relations`, hidden: true }, `${t('relationshipDescription')} ${t('graphMotionHint')}`),
    h('div', { className: 'dstg-diagram', ref: diagramRef },
      h('div', { className: 'dstg-network', ref: stageRef, 'data-solo': !hasOperations || undefined, 'data-preview': preview !== null || undefined },
        h('canvas', { className: 'dstg-connections', ref: canvasRef, 'aria-hidden': true }),
        h('canvas', { className: 'dstg-branch-focus', ref: focusRef, 'aria-hidden': true }),
        roleNode('planning'), hasOperations && roleNode('operations'), roleNode('tutoring'),
        h('ul', { className: 'dstg-subjects', 'aria-label': t('tutoring') }, groups.map(group => groupNode(group, 'tutoring'))),
      ),
      otherGroups.length > 0 && h('div', { className: 'dstg-other' },
        h('h3', { id: `${PANEL}:other` }, t('other')),
        h('ul', { className: 'dstg-other-nodes', 'aria-labelledby': `${PANEL}:other` },
          otherGroups.map(group => groupNode(group, 'other')),
        ),
      ),
      h('canvas', { className: 'dstg-signals', ref: signalsRef, 'aria-hidden': true }),
    ),
  );
}

function ConfiguredOverview({
  bindings, t, useSessions, useSessionStatus, useWorkspaces, useSessionAccess, useRemoteAccess, useResource,
  readPresets, readStudyFile, readEvents, onConnectionReset, openSession, close,
}) {
  const allowed = useRemoteAccess('agentPresets/list');
  const roster = usePresetRoster(allowed, readPresets, onConnectionReset);
  const sessionList = useSessions(wholeSnapshot);
  const sessionStatuses = useSessionStatus(wholeSnapshot);
  const workspaceList = useWorkspaces(wholeSnapshot);
  const roles = React.useMemo(() => buildOverview(roster.rows, sessionList, workspaceList, bindings), [roster, sessionList, workspaceList, bindings]);
  const [selection, setSelection] = React.useState('planning');
  const [preferredView, setPreferredView] = React.useState('pending');
  const detailsRef = React.useRef(null);
  const graphRef = React.useRef(null);
  const revealAfterSelection = React.useRef(false);
  const tutoring = roles.find(role => role.id === 'tutoring');
  const other = roles.find(role => role.id === 'other');
  const ownRole = roles.find(role => role.groups.some(group => group.id === selection));
  const selectedRole = ownRole || roles.find(role => role.id === selection) || roles[0];
  const subject = ownRole?.groups.find(group => group.id === selection);
  const railGroup = subject ?? (selectedRole.groups.length === 1 ? selectedRole.groups[0] : null);
  const title = subject ? groupTitle(subject, t) : t(selectedRole.id);
  const known = roster.status === 'ready' && sessionList.phase === 'ready' && workspacesReady(workspaceList);
  const activity = React.useMemo(() => overviewActivity(roles, sessionList, sessionStatuses, known, bindings.revision),
    [roles, sessionList, sessionStatuses, known, bindings.revision]);
  const groups = roles.flatMap(role => role.groups);
  const sessionsBySubject = Object.fromEntries(groups.map(group => [group.id, group.sessions]));
  const sessionCount = new Set(groups.flatMap(group => group.sessions.map(session => session.id))).size;
  const presetCount = new Set(groups.flatMap(group => group.preset ? [group.preset.id] : [])).size;
  const status = !allowed || roster.status === 'error' ? t('presetUnavailable')
    : workspaceList.state === 'error' ? t('workspaceUnavailable')
    : !known ? t('loading') : '';
  const coordinationState = !readStudyFile || !allowed || roster.status === 'error' || workspaceList.state === 'error'
    ? 'unavailable' : known ? 'ready' : 'loading';

  function revealCoordination() {
    const panel = graphRef.current?.querySelector('.dstg-comms');
    panel?.focus({ preventScroll: true });
    panel?.scrollIntoView({ block: 'nearest' });
  }
  React.useLayoutEffect(() => {
    if (!revealAfterSelection.current) return;
    revealAfterSelection.current = false;
    revealCoordination();
  }, [selection]);

  function select(id) {
    const details = detailsRef.current;
    if (details && id !== selection) details.scrollTop = 0;
    const stacked = details && graphRef.current && details.offsetTop > graphRef.current.offsetTop;
    if (stacked && id === selection) revealCoordination();
    else if (stacked) revealAfterSelection.current = true;
    setSelection(id);
  }

  return h('div', { className: 'dstg-page', 'aria-labelledby': `${PANEL}:title` },
    h('style', null, styles),
    h('div', { className: 'dstg-inner' },
      h('header', { className: 'dstg-header' },
        h('div', { className: 'dstg-heading' },
          h('span', { className: 'dstg-book' }, h(BookIcon, { size: 26 })),
          h('div', null,
            h('h1', { id: `${PANEL}:title` }, t('title')),
            h('p', null, t('description')),
          ),
        ),
        h('div', { className: 'dstg-header-actions' },
          h('dl', { className: 'dstg-stats' },
            h('div', null, h('dt', null, t('presetCountLabel')), h('dd', null, roster.status === 'ready' ? presetCount : '—')),
            h('div', null, h('dt', null, t('sessionCountLabel')), h('dd', null, known ? sessionCount : '—')),
          ),
          h('button', { className: 'dstg-close', type: 'button', onClick: close }, t('close')),
        ),
      ),
      status && h('p', { className: 'dstg-status', role: 'status' }, status),
      h('div', { className: 'dstg-dashboard' },
        h('div', { className: 'dstg-graph-cell', ref: graphRef },
          h(RelationshipGraph, {
            groups: tutoring.groups, otherGroups: other.groups, hasOperations: Boolean(bindings.operations),
            selection, known, t, ...activity, onSelect: select,
          }),
          h(CoordinationPanel, {
            key: selection, bindings, selection, sessionsBySubject, title, t, state: coordinationState,
            preferredView, onViewChange: setPreferredView,
            useSessionAccess, useResource, readStudyFile, readEvents, onConnectionReset, openSession,
          }),
        ),
        h('section', {
          className: 'dstg-panel dstg-details', id: `${PANEL}:details`, tabIndex: 0,
          'aria-labelledby': `${PANEL}:details-title`, ref: detailsRef,
        },
          h('header', { className: 'dstg-panel-header' },
            h('span', { className: 'dstg-meta' }, t('sessions')),
            h('h2', { id: `${PANEL}:details-title` }, title),
          ),
          railGroup
            ? h(PresetGroup, {
                key: railGroup.id, group: railGroup, statuses: known ? sessionStatuses : undefined,
                t, useSessionAccess, openSession, known,
              })
            : h('p', { className: 'dstg-rail-hint' }, t('chooseSubjectForSessions')),
        ),
      ),
    ),
  );
}

function Overview(props) {
  if (props.bindings) return h(ConfiguredOverview, props);
  const { t, close } = props;
  return h('div', { className: 'dstg-page' },
    h('style', null, styles),
    h('div', { className: 'dstg-inner' },
      h('section', { className: 'dstg-panel', 'aria-labelledby': `${PANEL}:setup-title` },
        h('header', { className: 'dstg-panel-header' },
          h('h1', { id: `${PANEL}:setup-title` }, t('title')),
          h('p', null, t('overviewNotBound')),
          h('button', { className: 'dstg-close', type: 'button', onClick: close }, t('close')),
        ),
      ),
    ),
  );
}

function readOverviewBindings() {
  const value = globalThis[STUDY_OVERVIEW_GLOBAL];
  if (!value || typeof value.revision !== 'string' || !/^[a-f0-9]{64}$/u.test(value.revision)) return null;
  try {
    const bindings = normalizeStudyBindings(value);
    if (!bindings) return null;
    const timeZone = typeof value.timeZone === 'string' ? value.timeZone : undefined;
    // Constructing the formatter here rejects invalid time zones before mounting.
    new Intl.DateTimeFormat('sv-SE', { timeZone });
    return { ...bindings, revision: value.revision, timeZone };
  } catch {
    return null;
  }
}

return {
  inject: [
    'slots', 'layout', 'locale', 'uiWorkspace', 'sessions', 'remote', 'remote.agentPresets',
    'remote.workspaceFiles', 'remote.session', 'remoteAccess',
  ],
  apply(ctx) {
    const { layout } = ctx;
    ctx.effect(() => ctx.locale.register(NS, dictionaries), `${PACKAGE}: dictionaries`);
    const t = ctx.locale.bind(NS);
    const face = {
      bindings: readOverviewBindings(),
      readPresets: ctx.remote.agentPresets,
      readStudyFile: ctx.remote.workspaceFiles && ((sessionId, path, limit, signal) =>
        ctx.remote.workspaceFiles.read(sessionId, path, { limit }, signal)),
      readEvents: ctx.remote.session && ((request, signal) => ctx.remote.session.events(request, signal)),
      onConnectionReset: listener => ctx.on('connection/reset', listener),
      openSession(id) {
        if (ctx.sessions.list.getSnapshot().ids.includes(id)) ctx.uiWorkspace.openSession(id);
      },
      close() { if (layout.panelInfo.getSnapshot().activePanelId === PANEL) layout.selectPanel(null); },
    };
    ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
      name: 'conversation.session.header.utilities', id: `${PACKAGE}:weekly-tasks`, order: -6,
      locale: NS, inject: () => ({ bindings: face.bindings, readStudyFile: face.readStudyFile }),
    }, ConversationTaskEntry));
    ctx.slots.inject('main', function* () {
      yield ctx.slots.register({ name: 'main', key: PANEL, locale: NS, inject: () => face }, Overview);
      yield ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist', id: PANEL, locale: NS, label: () => t('title'), order: 30,
      }, BookIcon));
      yield face.close;
    });
  },
};
