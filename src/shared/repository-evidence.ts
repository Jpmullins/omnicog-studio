import { z } from 'zod'

export const repositoryEvidencePath = z.string().min(1).max(4096).refine(path =>
  !path.startsWith('/') && !/[\\\x00-\x1f\x7f]/.test(path) && path.split('/').every(part => part !== '' && part !== '.' && part !== '..'),
'Choose a relative file path inside the selected repository.')
export const repositoryEvidencePaths = z.array(repositoryEvidencePath).min(1).max(8).refine(paths => new Set(paths).size === paths.length, 'Choose each file once.')
export const repositoryProvenance = z.strictObject({ kind: z.literal('repository'), repository: z.string().min(1).max(240),
  revision: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/), paths: repositoryEvidencePaths, capturedAt: z.iso.datetime() })
