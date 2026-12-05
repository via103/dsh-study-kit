import { createHash } from 'node:crypto'
import { z } from 'zod'
import { normalizeStudyBindings, OVERVIEW_SUBJECTS, STUDY_OVERVIEW_GLOBAL } from './overview/src/model.js'

export const name = 'study-suite'

const subjectBinding = z.strictObject({ folder: z.string(), preset: z.string() })
export const Config = z.looseObject({
  overview: z.boolean().optional(),
  studyRoot: z.string().optional(),
  subjects: z.partialRecord(z.enum(OVERVIEW_SUBJECTS), subjectBinding).optional(),
  operations: z.strictObject({
    workspace: z.string(), sessionId: z.string(), preset: z.string().optional(),
  }).optional(),
  parts: z.array(z.string()).optional(),
  options: z.record(z.string(), z.unknown()).optional(),
}).default({}).superRefine((config, check) => {
  if (config.overview !== true || config.parts !== undefined) return
  try {
    normalizeStudyBindings(config)
  } catch (error) {
    check.addIssue({ code: 'custom', message: error.message })
  }
})

export async function apply(ctx, config) {
  if (config?.overview !== true || config.parts !== undefined) {
    const suite = await import('./study-suite.js')
    return suite.apply(ctx, config)
  }
  const bindings = normalizeStudyBindings(config)
  if (!bindings) return
  // A different mapping must invalidate the checkpoint and any stale client signals.
  const revision = createHash('sha256').update('study-overview:3\n').update(JSON.stringify(bindings)).digest('hex')
  const activity = await import('./overview/host-activity.js')
  await ctx.plugin(activity, { bindings, revision })
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  ctx.on('webserver/index-inject', (table, peer) => {
    if (peer?.principal.kind === 'owner') {
      table.push({ kind: 'global', name: STUDY_OVERVIEW_GLOBAL, value: { ...bindings, revision, timeZone } })
    }
  })
}
