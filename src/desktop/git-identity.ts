import type { GitCommitIdentity, GitIdentity } from '../shared/git.js'

export type GitHubAccount = { id: number; login: string }

type GitReader = (args: string[], environment?: NodeJS.ProcessEnv) => Promise<string>
const explicitIdentity = ['-c', 'user.useConfigOnly=true']

export function commitIdentityEnvironment({ author, committer }: Pick<GitCommitIdentity, 'author' | 'committer'>): NodeJS.ProcessEnv {
  return {
    GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email,
    GIT_COMMITTER_NAME: committer.name, GIT_COMMITTER_EMAIL: committer.email,
  }
}

function readIdent(value: string): GitIdentity | undefined {
  const match = /^(.+) <([^<>\r\n]+)> -?\d+ [+-]\d{4}$/.exec(value.trimEnd())
  if (match) return { name: match[1], email: match[2] }
}

async function readPair(git: GitReader, source: GitCommitIdentity['source'], fallback: string[] = [], environment?: NodeJS.ProcessEnv): Promise<GitCommitIdentity | undefined> {
  const names = ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']
  const [author, committer] = await Promise.all(names.map(name =>
    git([...explicitIdentity, ...fallback, 'var', name], environment).then(readIdent, () => undefined),
  ))
  if (author && committer) return { author, committer, source }
}

async function configured(git: GitReader, key: string) {
  return git(['config', '--get', key]).then(value => Boolean(value.trim()), () => false)
}

export async function resolveGitCommitIdentity(git: GitReader, account?: GitHubAccount, entered?: GitIdentity) {
  if (entered) return readPair(git, 'entered', [], commitIdentityEnvironment({ author: entered, committer: entered }))
  const current = await readPair(git, 'git')
  if (current || !account) return current

  const [hasName, hasEmail] = await Promise.all([configured(git, 'user.name'), configured(git, 'user.email')])
  const fallback = []
  if (!hasName) fallback.push('-c', 'user.name=' + account.login)
  if (!hasEmail) fallback.push('-c', `user.email=${account.id}+${account.login}@users.noreply.github.com`)
  if (fallback.length) return readPair(git, 'github', fallback)
}
