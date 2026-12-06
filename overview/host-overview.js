import { createHash } from 'node:crypto'
import { discoverStudyBindings } from './discovery.js'
import { studyActivityDefinition } from './host-activity.js'
import { STUDY_OVERVIEW_ROUTE } from './src/model.js'

export const name = 'study-overview-host'
export const inject = [
  'webServer', 'connection', 'workspaceRegistry', 'sessionQuery', 'agentPresets', 'sessions', 'sessionProjections',
]

export function apply(ctx, { configured }) {
  const lifetime = new AbortController()
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const headers = { 'cache-control': 'no-store' }
  let handle
  let current
  let pending

  async function discover() {
    const bindings = await discoverStudyBindings(ctx, configured, lifetime.signal)
    const revision = bindings && createHash('sha256').update('study-overview:4\n').update(JSON.stringify(bindings)).digest('hex')
    if (current?.revision === revision) return current
    await handle?.dispose()
    lifetime.signal.throwIfAborted()
    handle = undefined
    current = undefined
    if (!bindings) return null
    handle = await ctx.sessionProjections.register(studyActivityDefinition(bindings, revision))
    lifetime.signal.throwIfAborted()
    current = { ...bindings, revision, timeZone }
    return current
  }

  ctx.effect(() => {
    const dispose = ctx.webServer.register({
      kind: 'exact', path: `/${STUDY_OVERVIEW_ROUTE}`,
      async resource(request, peer) {
        const admission = peer ? { peer } : ctx.connection.admit(request)
        if (!('peer' in admission)) return new Response(null, { status: admission.rejection, headers })
        if (admission.peer.principal.kind !== 'owner') return new Response(null, { status: 403, headers })
        try {
          pending ??= discover().finally(() => { pending = undefined })
          return Response.json({ bindings: await pending }, { headers })
        } catch (error) {
          if (!lifetime.signal.aborted) ctx.logger.warn(`Study overview: ${error.message}`)
          return new Response(null, { status: 503, headers })
        }
      },
    })
    return async () => {
      lifetime.abort()
      dispose()
      await pending?.catch(() => undefined)
      await handle?.dispose()
    }
  }, 'study overview discovery')
}
