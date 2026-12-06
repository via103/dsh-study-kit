export const STUDY_OVERVIEW_ROUTE = 'study-overview/bindings';
const OTHER_SUBJECTS = ['mind-companion', 'competition-coach'];
const RESERVED_SUBJECT_IDS = new Set([
  'planning', 'tutoring', 'operations', 'other', 'study-planner', 'cordis', 'constructor', 'prototype',
]);

// Keep POSIX paths case-sensitive while accepting either separator on Windows.
function normalizedWorkspacePath(value) {
  if (typeof value !== 'string' || !value || /[\u0000\r\n]/u.test(value)) return '';
  const windows = /^[A-Za-z]:[\\/]|^[\\/]{2}[^\\/]/u.test(value);
  const path = windows ? value.replace(/\\/g, '/') : value;
  const trimmed = path.replace(/\/+$/u, '');
  return trimmed || (path.startsWith('/') ? '/' : '');
}

export function workspacePathKey(value) {
  const path = normalizedWorkspacePath(value);
  return /^[A-Za-z]:|^\/\//u.test(path) ? path.toLowerCase() : path;
}

function studyAbsolutePath(value) {
  if (typeof value !== 'string') return '';
  const candidate = value.trim();
  const path = normalizedWorkspacePath(candidate);
  if (!path || !/^[A-Za-z]:[\\/]|^[\\/]{2}[^\\/]|^\//u.test(candidate)) return '';
  if (path.split('/').some(part => part === '.' || part === '..')) return '';
  if (path.startsWith('//') && !/^\/\/[^/]+\/[^/]+/u.test(path)) return '';
  return /^[A-Za-z]:$/u.test(path) ? `${path}/` : path;
}

export function studyPathJoin(root, relative) {
  return `${root.endsWith('/') ? root : `${root}/`}${relative}`;
}

export function normalizeStudyBindings(config = {}) {
  const { studyRoot, subjects, operations } = config;
  if (studyRoot === undefined && subjects === undefined && operations === undefined) return null;
  const root = studyAbsolutePath(studyRoot);
  if (!root) throw new Error('Study overview requires an absolute studyRoot path.');
  if (subjects !== undefined && (!subjects || typeof subjects !== 'object' || Array.isArray(subjects))) {
    throw new Error('Study overview subjects must be a map of subject bindings.');
  }
  const usedPaths = new Set();
  const bound = Object.fromEntries(Object.entries(subjects ?? {}).map(([id, input]) => {
    if (!/^[a-z][a-z0-9-]*$/u.test(id) || RESERVED_SUBJECT_IDS.has(id)) {
      throw new Error(`Invalid study overview subject key: ${id}`);
    }
    const folder = input?.folder?.trim?.();
    const preset = input?.preset?.trim?.();
    if (!folder || folder === '.' || folder === '..' || /[\\/:\u0000-\u001f]/u.test(folder) || /[. ]$/u.test(folder)) {
      throw new Error(`Study overview ${id} must have a single folder name under studyRoot.`);
    }
    if (!preset || /[\s\u0000-\u001f]/u.test(preset)) throw new Error(`Study overview ${id} requires a preset ID.`);
    const key = workspacePathKey(studyPathJoin(root, folder));
    if (usedPaths.has(key)) throw new Error('Study overview subjects must use distinct folders.');
    usedPaths.add(key);
    return [id, { folder, preset, ...((input.metadataOnly === true || id === 'netsec-tutor') && { metadataOnly: true }) }];
  }));
  let ops;
  if (operations !== undefined) {
    const workspace = studyAbsolutePath(operations?.workspace);
    const sessionId = operations?.sessionId;
    const preset = operations?.preset ?? 'cordis';
    if (!workspace || typeof sessionId !== 'string' || !/^session-[\w-]+$/u.test(sessionId)
      || typeof preset !== 'string' || !preset || /[\s\u0000-\u001f]/u.test(preset)) {
      throw new Error('Study overview operations needs a workspace path, exact session ID and optional preset ID.');
    }
    ops = { workspace, sessionId, preset };
  }
  return { studyRoot: root, subjects: bound, ...(ops && { operations: ops }) };
}

function studyFolders(bindings) {
  return Object.fromEntries(Object.entries(bindings.subjects).map(([id, binding]) => [id, binding.folder]));
}

export function studyGroupSpecs(bindings) {
  const subjects = Object.entries(bindings.subjects).map(([id, { folder, preset }]) => ({
    id, folder, presetId: preset, path: studyPathJoin(bindings.studyRoot, folder),
  }));
  const operations = bindings.operations;
  return {
    planning: [{ id: 'study-planner', presetId: 'study-planner', path: bindings.studyRoot }],
    tutoring: subjects.filter(group => !OTHER_SUBJECTS.includes(group.id)),
    other: subjects.filter(group => OTHER_SUBJECTS.includes(group.id)),
    operations: operations ? [{ id: 'cordis', presetId: operations.preset, path: operations.workspace, sessionId: operations.sessionId }] : [],
  };
}

function workspacesReady(workspaceList) {
  return workspaceList.phase === 'ready' && workspaceList.state !== 'error';
}

function taskSubjectForSession(workspaceList, sessionId, presetId, bindings) {
  if (!bindings || !presetId || !workspacesReady(workspaceList) || workspaceList.archivedSessionIds.includes(sessionId)
    || sessionId === bindings.operations?.sessionId) return null;
  const roles = studyGroupSpecs(bindings);
  const subjects = [...roles.tutoring, ...roles.other].filter(group => group.id !== 'mind-companion' && group.presetId === presetId);
  for (const workspace of workspaceList.items) {
    if (!workspace.sessionIds.includes(sessionId)) continue;
    const subject = subjects.find(group => workspacePathKey(group.path) === workspacePathKey(workspace.path));
    if (subject) return subject.id;
  }
  return null;
}

export function buildOverview(presets, sessionList, workspaceList, bindings) {
  const presetsById = new Map(presets.map(preset => [preset.id, preset]));
  const workspaces = workspacesReady(workspaceList) ? workspaceList.items : [];
  const workspacesByPath = new Map(workspaces.map(workspace => [workspacePathKey(workspace.path), workspace]));
  const archived = new Set(workspaceList.archivedSessionIds);
  const sessionOrder = new Map((sessionList.phase === 'ready' ? sessionList.ids : []).map((id, index) => [id, index]));
  const groups = studyGroupSpecs(bindings);
  const presetUse = new Map();
  for (const spec of [...groups.tutoring, ...groups.other]) {
    presetUse.set(spec.presetId, (presetUse.get(spec.presetId) ?? 0) + 1);
  }

  return Object.entries(groups).map(([id, specs]) => ({
    id,
    groups: specs.map(spec => {
      const preset = presetsById.get(spec.presetId);
      const workspace = workspacesByPath.get(workspacePathKey(spec.path));
      const sessions = [];
      for (const sessionId of workspace?.sessionIds ?? []) {
        if (!sessionOrder.has(sessionId)) continue;
        const row = sessionList.byId[sessionId];
        if (!row || row.origin === 'subagent') continue;
        if (spec.sessionId ? sessionId !== spec.sessionId : sessionId === bindings.operations?.sessionId) continue;
        if (row.projectionValues?.agentPreset === spec.presetId) {
          sessions.push({ id: sessionId, title: row.displayTitle || sessionId, archived: archived.has(sessionId) });
        }
      }
      sessions.sort((a, b) => sessionOrder.get(a.id) - sessionOrder.get(b.id));
      return { id: spec.id, folder: spec.folder, preset, sharedPreset: presetUse.get(spec.presetId) > 1, workspace, sessions };
    }),
  }));
}
