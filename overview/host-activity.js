import { createHash } from 'node:crypto'
import { z } from 'zod'
import {
  ARCHIVE_NAME, NOTICE_NAME, OUTLINE_NAME, PLAN_NAME, ROUTE_NAME, TASK_NAME,
  name as companionPlugin,
} from '../companion-core.js'
import { COMPANION_NOTE_NAME } from '../plan-core.js'
import { weeklySnapshotItem, weeklyTaskVersion } from './src/coordination.js'
import { studyGroupSpecs, workspacePathKey } from './src/model.js'

const ACTIVITY_KEY = 'studyOverviewActivity'
const ACTIVITY_LIMIT = 6
const PENDING_LIMIT = 64
const MIND = 'mind-companion'
const TASK_HEADER = '【本周任务·总规划下发】'
const MUTATION_TOOLS = ['write', 'edit']

function studyActivityScope(bindings) {
  const groups = studyGroupSpecs(bindings)
  const rootPath = workspacePathKey(bindings.studyRoot)
  const subjects = [...groups.tutoring, ...groups.other].filter(group => !bindings.subjects[group.id].metadataOnly);
  const subjectByPath = new Map(subjects.map(group => [workspacePathKey(group.path), group.id]))
  const presets = new Map([['planning', 'study-planner'], ...subjects.map(group => [group.id, group.presetId])])
  if (bindings.operations) presets.set('operations', bindings.operations.preset)
  return { rootPath, subjectByPath, presets, operations: bindings.operations }
}

function nodeForHeader(header, scope) {
  if (header.origin === 'subagent' || (header.delegationDepth ?? 0) !== 0 || typeof header.cwd !== 'string') return null
  const workspace = workspacePathKey(header.cwd)
  if (scope.operations && scope.operations.sessionId === header.id) {
    return workspace === workspacePathKey(scope.operations.workspace) ? 'operations' : null
  }
  if (workspace === scope.rootPath) return 'planning'
  return scope.subjectByPath.get(workspace) ?? null
}

function actorForPreset(node, presetId, scope) {
  return node && scope.presets.get(node) === presetId ? node : null
}

function digest(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function record(state, event, kind, from, to) {
  const activities = state.activities.filter(row => row.kind !== kind || row.from !== from || row.to !== to)
  return {
    ...state,
    activities: [{ kind, from, to, at: event.time, seq: event.seq }, ...activities].slice(0, ACTIVITY_LIMIT),
  }
}

function taskSnapshot(state, event) {
  if (event.surfaceOp !== 'append' || ['planning', 'operations', MIND].includes(state.actor)) return state
  const { role, source, content } = event.data ?? {}
  if (role !== 'user' || source?.kind !== `plugin:${companionPlugin}` || source.plugin !== companionPlugin
    || source.form !== 'snapshot' || !Array.isArray(content) || content.length !== 1 || content[0]?.type !== 'text') return state
  const text = content[0].text
  if (typeof text !== 'string' || !text.startsWith(TASK_HEADER)) return state
  const split = text.indexOf('\n\n')
  if (split < 0) return state
  const body = text.slice(split + 2)
  if (!weeklySnapshotItem(body, 0)) return state
  const version = digest(weeklyTaskVersion(body))
  if (version === state.lastTaskVersion) return state
  return record({ ...state, lastTaskVersion: version }, event, 'receive', 'planning', state.actor)
}

function mutationTarget(path, scope) {
  if (typeof path !== 'string') return null
  const key = workspacePathKey(path)
  const split = key.lastIndexOf('/')
  if (split < 0) return null
  const parent = key.slice(0, split) || '/'
  const file = key.slice(split + 1)
  const windows = /^[a-z]:|^\/\//u.test(key)
  const isNamed = name => file === (windows ? name.toLowerCase() : name)
  if (parent === scope.rootPath && [PLAN_NAME, NOTICE_NAME].some(isNamed)) {
    return { owner: 'planning', type: 'update' }
  }
  const owner = scope.subjectByPath.get(parent)
  if (!owner) return null
  if (isNamed(TASK_NAME) && owner !== MIND) return { owner, type: 'task' }
  if (isNamed(OUTLINE_NAME) && owner !== MIND) return { owner, type: 'outline' }
  const ownedFiles = owner === MIND ? [COMPANION_NOTE_NAME] : [ARCHIVE_NAME, ROUTE_NAME]
  return ownedFiles.some(isNamed) ? { owner, type: 'update' } : null
}

function committedChange(name, meta, task) {
  if (!Array.isArray(meta?.diffs)) return false
  if (name === 'write') {
    if (meta.operation === 'create') return meta.diffs.length === 0
    if (meta.operation !== 'update') return false
  } else if (meta.operation !== undefined) {
    return false
  }
  return meta.diffs.some(hunk => {
    if ((hunk?.oldText !== null && typeof hunk?.oldText !== 'string') || typeof hunk?.newText !== 'string'
      || hunk.path !== meta.path) return false
    return task ? weeklyTaskVersion(hunk.oldText ?? '') !== weeklyTaskVersion(hunk.newText)
      : hunk.oldText !== hunk.newText
  })
}

function mutationResult(state, event, name, meta, scope) {
  const target = mutationTarget(meta?.path, scope)
  if (!target || state.actor === target.owner) return state
  if (target.type === 'task') {
    if (state.actor !== 'planning' || !committedChange(name, meta, true)) return state
    return record(state, event, 'publish', state.actor, target.owner)
  }
  // Outlines are shared across subjects. Other cross-owner changes are shown
  // only from the designated operations session.
  if ((target.type !== 'outline' && state.actor !== 'operations') || !committedChange(name, meta, false)) return state
  return record(state, event, 'update', state.actor, target.owner)
}

function fold(state, event, scope) {
  if (!state.node || !Number.isSafeInteger(event.seq) || event.seq < 0
    || !Number.isSafeInteger(event.time) || event.time < 0) return state
  const data = event.data ?? {}
  // A blank session can switch presets. Inherited selections establish the
  // preset for a fork, while only the fork's own events can emit activity.
  if (event.type === 'agent-preset/selected') {
    const actor = actorForPreset(state.node, data.agentPreset, scope)
    if (actor === state.actor) return state
    return { ...state, actor, lastTaskVersion: null, activities: [], pending: [] }
  }
  if (!state.actor || event.seq < state.firstOwnSeq) return state
  switch (event.type) {
    case 'user/message':
      return taskSnapshot(state, event)
    case 'tool/call': {
      if (!MUTATION_TOOLS.includes(data.name) || typeof data.callId !== 'string') return state
      const pending = { seq: event.seq, call: digest(data.callId), name: data.name }
      return { ...state, pending: [...state.pending, pending].slice(-PENDING_LIMIT) }
    }
    case 'tool/result': {
      if (event.surfaceOp !== 'append' || event.sourceEventSeqs?.length !== 1) return state
      const callSeq = event.sourceEventSeqs[0]
      const call = state.pending.find(item => item.seq === callSeq)
      if (!call) return state
      const next = { ...state, pending: state.pending.filter(item => item !== call) }
      const { message, error, meta } = data
      const source = message?.source
      if (message?.role !== 'tool' || message.isError !== false || error !== undefined || source?.kind !== 'tool'
        || typeof source.callId !== 'string' || digest(source.callId) !== call.call) return next
      return mutationResult(next, event, call.name, meta, scope)
    }
    case 'tool/ptc-dispatch':
      // The committed bridge event carries the settled sub-tool name and its
      // pipeline-owned result metadata separately from returned text.
      return data.isError === false && data.error === undefined && MUTATION_TOOLS.includes(data.name)
        ? mutationResult(state, event, data.name, data.meta, scope) : state
    default:
      return state
  }
}

export function studyActivityDefinition(bindings, revision) {
  const scope = studyActivityScope(bindings)
  const graphId = z.enum([...scope.presets.keys()])
  const sequence = z.number().int().nonnegative()
  const hash = z.string().regex(/^[0-9a-f]{64}$/)
  const viewSchema = z.array(z.object({
    kind: z.enum(['publish', 'receive', 'update']), from: graphId, to: graphId, at: sequence, seq: sequence,
  })).max(ACTIVITY_LIMIT)
  const views = new WeakMap()
  function project(activities) {
    if (!views.has(activities)) views.set(activities, { revision, activities })
    return views.get(activities)
  }
  return {
    key: ACTIVITY_KEY,
    stateVersion: Number.parseInt(revision.slice(0, 12), 16) + 1,
    stateSchema: z.object({
      node: graphId.nullable(), actor: graphId.nullable(), firstOwnSeq: sequence,
      lastTaskVersion: hash.nullable(), activities: viewSchema,
      pending: z.array(z.object({ seq: sequence, call: hash, name: z.enum(MUTATION_TOOLS) })).max(PENDING_LIMIT),
    }),
    init(header, inheritedEventCount) {
      const node = nodeForHeader(header, scope)
      return {
        node, actor: actorForPreset(node, header.agentPreset, scope), firstOwnSeq: inheritedEventCount,
        lastTaskVersion: null, activities: [], pending: [],
      }
    },
    apply: (state, event) => fold(state, event, scope),
    wire: {
      viewSchema: z.object({ revision: z.literal(revision), activities: viewSchema }),
      view: state => project(state.activities),
    },
  }
}

export const name = 'study-overview-activity'
export const inject = ['sessionProjections']

export async function apply(ctx, { bindings, revision }) {
  await ctx.sessionProjections.register(studyActivityDefinition(bindings, revision))
}
