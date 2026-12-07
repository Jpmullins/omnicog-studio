import { z } from 'zod'

export const wptBrowsers = ['chrome', 'firefox', 'safari'] as const
export const wptPath = z.string().max(450).regex(/^\/css\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+\.(?:html?|xhtml|svg)$/)
export const wptCount = z.number().int().nonnegative().max(1_000_000)
export const wptSourceScope = z.strictObject({
  path: wptPath, browser: z.enum(wptBrowsers), revision: z.string().regex(/^[a-f0-9]{40}$/),
  run: z.string().regex(/^[0-9]{10,20}$/),
})
