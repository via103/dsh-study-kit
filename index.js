import { z } from 'zod'
import { normalizeStudyBindings } from './overview/src/model.js'

export const name = 'study-suite'

const subjectBinding = z.strictObject({ folder: z.string(), preset: z.string(), metadataOnly: z.boolean().optional() })
export const Config = z.looseObject({
  overview: z.boolean().optional(),
  studyRoot: z.string().optional(),
  subjects: z.record(z.string(), subjectBinding).optional(),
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
  const overview = await import('./overview/host-overview.js')
  await ctx.plugin(overview, { configured: normalizeStudyBindings(config) })
}
