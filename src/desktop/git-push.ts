type Git = (args: string[], options?: { github: boolean }) => Promise<string>

async function readPush(git: Git) {
  const [ref, urls] = await Promise.all([
    git(['symbolic-ref', '--quiet', 'HEAD']).then(value => value.trim()).catch(() => ''),
    git(['remote', 'get-url', '--push', '--all', 'origin']).catch(() => ''),
  ])
  if (!ref.startsWith('refs/heads/')) throw new Error('Check out a branch before pushing.')
  const destinations = urls.replace(/\n$/, '').split('\n')
  if (destinations.some(url => !url)) throw new Error('Set an origin remote before pushing.')
  const commit = await git(['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'])
    .then(value => value.trim()).catch(() => '')
  if (!commit) throw new Error('Make a commit on this branch before pushing.')
  return { ref, commit, urls, destinations }
}

export async function pushCurrentBranch(git: Git, confirm: (detail: string) => Promise<void>, isCurrent: () => boolean) {
  const reviewed = await readPush(git)
  const destinations = reviewed.destinations.map(url => url.replace(/^(https?:\/\/)[^/?#]*@/i, '$1'))
  const changed = 'The selected repository, branch, commit, or push destinations changed. Review a new push.'
  if (!isCurrent()) throw new Error(changed)
  await confirm([
    'Branch  ' + reviewed.ref.slice('refs/heads/'.length),
    'Commit  ' + reviewed.commit,
    '',
    ...destinations,
  ].join('\n'))
  const current = await readPush(git).catch(() => undefined)
  if (!isCurrent() || current?.ref !== reviewed.ref || current.commit !== reviewed.commit || current.urls !== reviewed.urls) {
    throw new Error(changed)
  }
  await git([
    '-c', 'remote.origin.mirror=false', 'push', '--no-follow-tags', '--recurse-submodules=no',
    '--', 'origin', reviewed.commit + ':' + reviewed.ref,
  ], { github: destinations.some(url => url.startsWith('https://github.com/')) })
}
