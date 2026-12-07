import assert from 'node:assert/strict'
import test from 'node:test'
import { parsePullRequestUrl, readPullRequest } from '../src/desktop/github-review.js'
import { pullRequestSource } from '../src/shared/git-review.js'
import { sourceSchema, sourceTextLimit } from '../src/shared/protocol.js'

const base = '1'.repeat(40)
const head = '2'.repeat(40)
const mergeBase = '3'.repeat(40)
const patch = '@@ -8,2 +8,2 @@\n Context\n-before\n+after'
const metadata = {
  number: 7, title: 'Clarify the value', state: 'open', merged: false, changed_files: 4,
  base: { ref: 'main', sha: base, repo: { full_name: 'team/project' } },
  head: { ref: 'updated-value', sha: head },
}

test('A GitHub review uses the captured commit SHAs and sends only selected complete patches', async () => {
  const urls: string[] = []
  const review = await readPullRequest('https://github.com/team/project/pull/7/files#diff-example', async path => {
    urls.push(path)
    if (path.endsWith('/pulls/7')) return metadata
    return {
      base_commit: { sha: base }, merge_base_commit: { sha: mergeBase }, files: [
        { filename: 'src/correct.txt', status: 'modified', additions: 1, deletions: 1, patch },
        { filename: 'src/truncated.txt', status: 'modified', additions: 1, deletions: 1,
          patch: '@@ -1,2 +1,2 @@\n-before\n+after' },
        { filename: 'assets/logo.png', status: 'modified', additions: 0, deletions: 0 },
      ],
    }
  })
  assert.deepEqual(urls, [
    '/repos/team/project/pulls/7',
    '/repos/team/project/compare/' + base + '...' + head + '?per_page=1',
  ])
  assert.equal(review.url, 'https://github.com/team/project/pull/7')
  assert.equal(review.headSha, head)
  assert.deepEqual(review.files.map(file => file.complete), [true, false, false])
  const result = pullRequestSource(review, [review.files[0]])
  assert.ok(result.source)
  assert.deepEqual(sourceSchema.parse(result.source), result.source)
  assert.ok(result.source.text.includes('Selected patches cover 1 of 4 files'))
  assert.ok(result.source.text.includes('Diff starts at merge base ' + mergeBase))
  assert.ok(result.source.text.includes(patch))
  assert.ok(!result.source.text.includes('truncated.txt'))
  assert.equal(pullRequestSource(review, review.files).source, undefined)
  const oversized = pullRequestSource(review, [{ ...review.files[0], patch: 'a'.repeat(sourceTextLimit) }])
  assert.ok(oversized.size > sourceTextLimit)
  assert.equal(oversized.source, undefined)
})

test('GitHub pull request review rejects unrelated URLs and mismatched repository revisions', async () => {
  for (const url of [
    'https://github.com.example.org/team/project/pull/7',
    'https://user:token@github.com/team/project/pull/7',
    'https://github.com/team/project/issues/7',
    'https://github.com/team/project/pull/7/anything',
  ]) assert.throws(() => parsePullRequestUrl(url), /GitHub pull request URL/)
  await assert.rejects(readPullRequest('https://github.com/team/project/pull/7', async () => ({
    ...metadata, number: 8,
  })), /different pull request/)
  await assert.rejects(readPullRequest('https://github.com/team/project/pull/7', async path => path.endsWith('/pulls/7') ? metadata : ({
    base_commit: { sha: head }, merge_base_commit: { sha: mergeBase }, files: [],
  })), /different base revision/)
})
