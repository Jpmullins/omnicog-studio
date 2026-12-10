import { z } from 'zod'
import type { GitSearchResult } from '../shared/git.js'

const repository = z.object({ full_name: z.string(), description: z.string().nullable(), html_url: z.url(), clone_url: z.url(), private: z.boolean() })
export async function createGitHubRepository(input: { name: string; description: string; private: boolean }, token: string): Promise<GitSearchResult> {
  let response: Response
  try {
    response = await fetch('https://api.github.com/user/repos', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
      headers: { authorization: 'Bearer ' + token, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'user-agent': 'Merocosm' },
      body: JSON.stringify({ ...input, auto_init: true }),
    })
  } catch { throw new Error('GitHub did not confirm repository creation. Check your GitHub repositories before retrying.') }
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(response.status === 422 ? 'GitHub could not create that repository. Check whether the name is already in use.'
      : 'GitHub declined repository creation (HTTP ' + response.status + '). Check that this connection can create repositories.')
  }
  const created = repository.parse(await response.json())
  return { name: created.full_name, description: created.description ?? undefined, url: created.html_url, cloneUrl: created.clone_url, private: created.private }
}
