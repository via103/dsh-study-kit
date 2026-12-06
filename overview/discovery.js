import { createHash } from 'node:crypto'
import { lstat, open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { ARCHIVE_NAME, PLAN_NAME } from '../companion-core.js'
import { COMPANION_NOTE_NAME } from '../plan-core.js'
import { normalizeStudyBindings, studyPathJoin, workspacePathKey } from './src/model.js'

const PLANNER = 'study-planner'
const PRESET_FILE = '.科目预设.json'
const PRESET_FILE_LIMIT = 64 * 1024
const PRESET_PROJECTION = new Set(['agentPreset'])
const NAMED_ROLES = new Set([
  'code-tutor', 'python-tutor', 'english-tutor', 'math-tutor', 'netsec-tutor', 'model-tutor',
  'mind-companion', 'competition-coach',
])

async function isFile(path) {
  try { return (await lstat(path)).isFile() }
  catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false; throw error }
}

async function readPresetMap(root) {
  const path = join(root, PRESET_FILE)
  let file
  try {
    if (!(await isFile(path))) return new Map()
    file = await open(path, 'r')
    const { size } = await file.stat()
    if (size > PRESET_FILE_LIMIT) return new Map()
    const buffer = Buffer.alloc(size + 1)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    if (bytesRead !== size) return new Map()
    const data = JSON.parse(buffer.toString('utf8', 0, bytesRead).replace(/^\uFEFF/u, ''))
    if (!data || typeof data !== 'object' || Array.isArray(data)) return new Map()
    return new Map(Object.entries(data).filter(([, value]) => typeof value === 'string' && value.trim()))
  } catch (error) {
    if (error instanceof SyntaxError || ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) return new Map()
    throw error
  } finally {
    await file?.close()
  }
}

function hasStudyModule(preset) {
  return preset.id !== PLANNER && preset.id !== 'cordis' && !preset.broken && preset.rows.some(row => {
    if (row.enabled !== true || typeof row.moduleName !== 'string') return false
    const name = row.moduleName.replace(/\\/gu, '/')
    return name === '@local/dsh-study' || /(?:^|\/)(?:study-suite|companion-core)\.js$/u.test(name)
  })
}

function subjectKey(folder, preset, used) {
  const preferred = preset === 'code-tutor' && folder.toLowerCase() === 'python' ? 'python-tutor' : preset
  if (NAMED_ROLES.has(preferred) && !used.has(preferred)) return preferred
  return `subject-${createHash('sha256').update(folder).digest('hex').slice(0, 24)}`
}

function recordedPreset(ctx, record, cache) {
  const { header } = record
  const session = ctx.sessions.get(header.id)
  if (session) return ctx.agentPresets.presetForSession(session)
  const values = cache?.cachedSnapshot(header, PRESET_PROJECTION)?.values
  return values && Object.hasOwn(values, 'agentPreset') ? values.agentPreset : header.agentPreset
}

async function chooseRoot(config, roots) {
  if (config) return config.studyRoot
  // Favor the latest registered planning workspace that has initialized its plan.
  for (const root of roots) {
    if (await isFile(join(root, PLAN_NAME))) return root
  }
  return roots.values().next().value
}

export async function discoverStudyBindings(ctx, configured, signal) {
  const workspaces = ctx.workspaceRegistry.list()
  const workspacePaths = new Map(workspaces.map(workspace => [workspacePathKey(workspace.path), workspace.path]))
  const members = new Map(workspaces.map(workspace => [workspacePathKey(workspace.path), new Set(workspace.sessionIds)]))
  const [records, presets] = await Promise.all([
    ctx.sessionQuery.listSessions(signal), ctx.agentPresets.compositionInventory(),
  ])
  signal.throwIfAborted()
  const availablePresets = presets.filter(hasStudyModule)
  const byId = new Map(availablePresets.map(preset => [preset.id, preset]))
  const byName = new Map()
  for (const preset of availablePresets) {
    if (!preset.name) continue
    byName.set(preset.name, byName.has(preset.name) ? null : preset)
  }
  const cache = ctx.get('sessionProjectionCache')
  const roots = new Set()
  const sessionsByPath = new Map()
  for (const record of records) {
    signal.throwIfAborted()
    const { header } = record
    if (header.origin === 'subagent' || (header.delegationDepth ?? 0) > 0) continue
    const path = workspacePathKey(header.cwd)
    if (!members.get(path)?.has(header.id)) continue
    const preset = recordedPreset(ctx, record, cache)
    if (preset === PLANNER) roots.add(workspacePaths.get(path))
    if (!byId.has(preset)) continue
    if (!sessionsByPath.has(path)) sessionsByPath.set(path, new Set())
    sessionsByPath.get(path).add(preset)
  }
  const root = await chooseRoot(configured, roots)
  if (!root) return null
  const subjects = new Map(Object.entries(configured?.subjects ?? {}))
  const usedPaths = new Set([...subjects.values()].map(({ folder }) => workspacePathKey(studyPathJoin(root, folder))))
  let entries
  try { entries = await readdir(root, { withFileTypes: true }) }
  catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return configured
    throw error
  }
  const declared = await readPresetMap(root)
  const folders = entries.filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh') || (a.name < b.name ? -1 : 1))
  for (const { name: folder } of folders) {
    signal.throwIfAborted()
    const path = studyPathJoin(root, folder)
    const key = workspacePathKey(path)
    if (usedPaths.has(key)) continue
    const named = declared.get(folder)?.trim()
    const candidates = sessionsByPath.get(key)
    // A recorded declaration wins. For an older workspace, use the preset only if the sessions agree.
    const recorded = candidates?.size === 1 ? byId.get(candidates.values().next().value) : undefined
    const preset = (named && (byId.get(named) ?? byName.get(named))) || recorded
    if (!preset || !/^[^\\/:\u0000-\u001f]+$/u.test(folder) || /[. ]$/u.test(folder) || folder.trim() !== folder) continue
    const notebook = preset.id === 'mind-companion' ? COMPANION_NOTE_NAME : ARCHIVE_NAME
    if (!await isFile(join(path, notebook))) continue
    const id = subjectKey(folder, preset.id, subjects)
    const metadataOnly = /netsec|cyber|network security|网安|网络安全/iu.test(`${preset.id} ${preset.name ?? ''} ${folder}`)
      || preset.rows.some(row => row.enabled === true && /(?:^|[/\\])netsec-range\.js$/u.test(row.moduleName))
    subjects.set(id, { folder, preset: preset.id, ...(metadataOnly && { metadataOnly }) })
  }
  return normalizeStudyBindings({ studyRoot: root, subjects: Object.fromEntries(subjects), operations: configured?.operations })
}
