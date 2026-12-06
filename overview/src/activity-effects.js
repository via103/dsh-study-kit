const STUDY_SIGNAL_LIFETIME = 3400;
const STUDY_SIGNAL_LIMIT = 3;
const STUDY_SIGNAL_KINDS = new Set(['publish', 'receive', 'update']);

function studySessionMotion(status) {
  if (status?.pendingInteraction) return 'waiting';
  return status?.running ? 'running' : undefined;
}

function overviewActivity(roles, sessionList, statuses, known, revision) {
  const motions = new Map();
  const signals = new Map();
  if (!known) return { motions, signals: [] };
  const now = Date.now();
  const graphIds = new Set(roles.flatMap(role => role.groups.map(group =>
    role.id === 'planning' || role.id === 'operations' ? role.id : group.id,
  )));
  for (const role of roles) {
    for (const group of role.groups) {
      const node = role.id === 'planning' || role.id === 'operations' ? role.id : group.id;
      for (const session of group.sessions) {
        if (session.archived) continue;
        const motion = studySessionMotion(statuses.get(session.id));
        if (motion === 'waiting' || (motion && !motions.has(node))) motions.set(node, motion);
        const projection = sessionList.projectionsBySession?.[session.id]?.values?.studyOverviewActivity
          ?? sessionList.byId[session.id]?.projectionValues?.studyOverviewActivity;
        if (projection?.revision !== revision || !Array.isArray(projection.activities)) continue;
        for (const row of projection.activities) {
          if (!row || !STUDY_SIGNAL_KINDS.has(row.kind) || !Number.isFinite(row.at)) continue;
          if (row.at + STUDY_SIGNAL_LIFETIME <= now || row.at > now + 1000) continue;
          if (row.from === row.to || !graphIds.has(row.from) || !graphIds.has(row.to)) continue;
          if ((row.kind === 'receive' ? row.to : row.from) !== node) continue;
          const pair = [row.from, row.to].sort().join('/');
          if ((signals.get(pair)?.at ?? -Infinity) <= row.at) signals.set(pair, row);
        }
      }
    }
  }
  return { motions, signals: [...signals.values()].sort((a, b) => b.at - a.at).slice(0, STUDY_SIGNAL_LIMIT) };
}

// Share the original curve geometry between the quiet diagram and its activity overlay.
function studyConnectionCurve(bounds, source, target, from, to, compact) {
  const startX = source.left + source.width / 2 - bounds.left;
  const targetCenter = target.left + target.width / 2 - bounds.left;
  const side = compact && from === 'tutoring' && Math.abs(targetCenter - startX) > 1
    ? Math.sign(targetCenter - startX) : 0;
  const roleInset = to === 'tutoring' ? Math.min(30, target.width * 0.16) : 0;
  const endX = targetCenter - side * target.width / 2 + Math.sign(startX - targetCenter) * roleInset;
  const startY = source.bottom - bounds.top;
  const endY = target.top - bounds.top + (side ? target.height / 2 : 0);
  const bend = Math.min(52, (endY - startY) * 0.55);
  return [[startX, startY], [startX, endY - bend], [side ? startX : endX, side ? endY : endY - bend], [endX, endY]];
}

function studyGraphCurves(bounds, source, target, from, to, compact, subjectsTop) {
  if (from !== 'tutoring' || target.top <= subjectsTop + 1) {
    return [studyConnectionCurve(bounds, source, target, from, to, compact)];
  }
  const x = source.left + source.width / 2 - bounds.left;
  const y = source.bottom - bounds.top;
  const targetX = target.left + target.width / 2 - bounds.left;
  const targetY = target.top - bounds.top;
  const shelf = targetY - 8;
  const bend = Math.sign(targetX - x) * 7;
  const turn = [x, shelf - 7];
  const across = [x + bend, shelf];
  return [
    [[x, y], [x, y], turn, turn],
    [turn, [x, shelf - 3], [x + bend / 2, shelf], across],
    [across, [targetX, shelf], [targetX, shelf], [targetX, targetY]],
  ];
}

function studySignalScene(diagram, network, canvas) {
  const bounds = canvas.getBoundingClientRect();
  const context = canvas.getContext('2d');
  if (!context || !bounds.width || !bounds.height) return null;
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.ceil(bounds.width * scale);
  const height = Math.ceil(bounds.height * scale);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  context.setTransform(width / bounds.width, 0, 0, height / bounds.height, 0, 0);
  const compact = window.getComputedStyle(network).getPropertyValue('--dstg-compact-branches').trim() === '1';
  const diagramStyle = window.getComputedStyle(diagram);
  const colors = {
    publish: diagramStyle.getPropertyValue('--dsw-alias-brand-primary').trim() || 'currentColor',
    receive: diagramStyle.getPropertyValue('--dsw-alias-state-success-primary').trim() || 'currentColor',
    update: diagramStyle.getPropertyValue('--dsw-alias-state-warn-primary').trim() || 'currentColor',
  };
  const nodes = new Map(Array.from(diagram.querySelectorAll('[data-graph-node]'), node => [node.dataset.graphNode, node.getBoundingClientRect()]));
  const subjects = network.querySelector('.dstg-subjects').getBoundingClientRect();
  return { bounds, context, colors, compact, nodes, subjects, paths: new Map() };
}

function studyOtherBranch(scene, hub, box) {
  const { bounds, subjects } = scene;
  const gutter = (subjects.left - bounds.left) / 2;
  const start = [hub.left + hub.width / 2 - bounds.left, hub.bottom - bounds.top];
  const end = [box.left + box.width / 2 - bounds.left, box.top - bounds.top];
  const rowGap = subjects.top - hub.bottom;
  const bend = Math.min(10, rowGap / 3);
  const shelf = start[1] + rowGap / 2;
  const approach = end[1] - 6;
  const down = [gutter, shelf + bend];
  const across = [gutter + bend, approach];
  return [
    [start, [start[0], shelf], [gutter, shelf - bend], down],
    [down, [gutter, approach - bend], [gutter, approach], across],
    [across, [end[0] - bend, approach], [end[0], approach], end],
  ];
}

function studySignalPath(scene, from, to) {
  const key = `${from}/${to}`;
  if (scene.paths.has(key)) return scene.paths.get(key);
  const hub = scene.nodes.get('tutoring');
  const fromBox = scene.nodes.get(from);
  const toBox = scene.nodes.get(to);
  if (!hub || !fromBox || !toBox) return null;

  function hubToNode(id, box) {
    if (id === 'planning' || id === 'operations') {
      return [studyConnectionCurve(scene.bounds, box, hub, id, 'tutoring', scene.compact).reverse()];
    }
    if (OTHER_SUBJECTS.includes(id)) return studyOtherBranch(scene, hub, box);
    return studyGraphCurves(scene.bounds, hub, box, 'tutoring', id, scene.compact, scene.subjects.top);
  }

  const reversed = hubToNode(from, fromBox).reverse().map(curve => curve.reverse());
  const curves = [...reversed, ...hubToNode(to, toBox)];
  const points = [];
  let length = 0;
  for (const [a, b, c, d] of curves) {
    for (let step = 0; step <= 24; step++) {
      const t = step / 24;
      const u = 1 - t;
      const point = a.map((value, axis) => u ** 3 * value + 3 * u ** 2 * t * b[axis] + 3 * u * t ** 2 * c[axis] + t ** 3 * d[axis]);
      const previous = points.at(-1);
      if (previous) length += Math.hypot(point[0] - previous.x, point[1] - previous.y);
      points.push({ x: point[0], y: point[1], length });
    }
  }
  const path = { points, length };
  scene.paths.set(key, path);
  return path;
}

function traceStudySignal(context, path, start, end) {
  if (start >= end) return false;
  const points = path.points;
  let started = false;
  context.beginPath();
  for (let i = 1; i < points.length; i++) {
    const left = points[i - 1];
    const right = points[i];
    if (right.length <= start || right.length === left.length) continue;
    if (left.length >= end) break;
    const span = right.length - left.length;
    const lo = (Math.max(start, left.length) - left.length) / span;
    const hi = (Math.min(end, right.length) - left.length) / span;
    const dx = right.x - left.x;
    const dy = right.y - left.y;
    if (!started) context.moveTo(left.x + lo * dx, left.y + lo * dy);
    context.lineTo(left.x + hi * dx, left.y + hi * dy);
    started = true;
  }
  return started;
}

function drawStudySignal(scene, signal, progress, reduced) {
  const path = studySignalPath(scene, signal.from, signal.to);
  if (!path?.length) return;
  const { context, colors } = scene;
  const length = path.length;
  const fade = reduced ? 1 : Math.min(1, progress * 10, (1 - progress) * 5);
  const head = Math.min(1, progress / 0.8) * length;
  context.save();
  context.strokeStyle = colors[signal.kind];
  context.lineCap = 'round';
  context.lineJoin = 'round';
  if (traceStudySignal(context, path, 0, length)) {
    context.lineWidth = reduced ? 2.8 : 3.3;
    context.globalAlpha = (reduced ? 0.9 : 0.35) * fade;
    context.stroke();
  }
  if (!reduced) {
    const tail = Math.min(78, length * 0.29);
    for (let layer = 0; layer < 3; layer++) {
      if (!traceStudySignal(context, path, Math.max(0, head - tail * (1 - layer * 0.31)), head)) continue;
      context.lineWidth = 7 - layer * 1.75;
      context.globalAlpha = [0.16, 0.31, 0.95][layer] * fade;
      context.stroke();
    }
  }
  context.restore();
}

function useStudySignalCanvas(diagramRef, networkRef, canvasRef, signals) {
  const current = React.useRef(signals);
  const requestDraw = React.useRef(null);
  React.useLayoutEffect(() => {
    current.current = signals;
    requestDraw.current?.();
  }, [signals]);

  React.useLayoutEffect(() => {
    const diagram = diagramRef.current;
    const network = networkRef.current;
    const canvas = canvasRef.current;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let scene = null;
    let frame = 0;
    let expiry = 0;

    function schedule() {
      window.clearTimeout(expiry);
      if (!frame && !document.hidden) frame = window.requestAnimationFrame(draw);
    }
    function invalidate() {
      scene = null;
      schedule();
    }
    function draw() {
      frame = 0;
      if (document.hidden) return;
      const now = Date.now();
      const active = current.current.filter(signal => now < signal.at + STUDY_SIGNAL_LIFETIME);
      if (!scene && active.length) scene = studySignalScene(diagram, network, canvas);
      if (scene) scene.context.clearRect(0, 0, scene.bounds.width, scene.bounds.height);
      else canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
      if (!active.length || !scene) return;
      const reduced = reducedMotion.matches;
      for (const signal of active) {
        drawStudySignal(scene, signal, Math.max(0, (now - signal.at) / STUDY_SIGNAL_LIFETIME), reduced);
      }
      if (reduced) {
        expiry = window.setTimeout(schedule, Math.max(1, Math.min(...active.map(signal => signal.at + STUDY_SIGNAL_LIFETIME - now))));
      } else {
        schedule();
      }
    }

    const layout = new ResizeObserver(invalidate);
    layout.observe(diagram);
    for (const node of diagram.querySelectorAll('[data-graph-node]')) layout.observe(node);
    const theme = new MutationObserver(invalidate);
    theme.observe(document.documentElement, { attributes: true });
    theme.observe(document.body, { attributes: true, attributeFilter: ['style', 'data-ds-dark-theme'] });
    reducedMotion.addEventListener('change', schedule);
    window.addEventListener('resize', invalidate);
    document.addEventListener('visibilitychange', invalidate);
    requestDraw.current = schedule;
    schedule();
    return () => {
      requestDraw.current = null;
      window.cancelAnimationFrame(frame);
      window.clearTimeout(expiry);
      layout.disconnect();
      theme.disconnect();
      reducedMotion.removeEventListener('change', schedule);
      window.removeEventListener('resize', invalidate);
      document.removeEventListener('visibilitychange', invalidate);
    };
  }, [canvasRef, diagramRef, networkRef]);
}
