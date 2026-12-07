import assert from 'node:assert/strict'
import test from 'node:test'
import { readGitHubIssue, readGitHubIssueComments } from '../src/desktop/github-issue.js'
import { issueSource } from '../src/shared/git-issue-source.js'
import { sourceSchema, sourceTextLimit } from '../src/shared/protocol.js'

const url = 'https://github.com/team/project/issues/41'
const updated = '2026-11-20T09:42:01Z'
const apiPath = '/repos/team/project/issues/41'
const apiUrl = 'https://api.github.com' + apiPath
const metadata = {
  number: 41, html_url: url, title: 'Clarify how the examples are grouped', state: 'open',
  user: { login: 'reader' }, body: 'The examples have headings but no table of contents.', updated_at: updated, comments: 31,
}
const comment = (id: number) => ({ id, issue_url: apiUrl, body: 'Discussion entry ' + id, user: { login: 'reviewer' }, updated_at: updated })

test('Issue snapshots carry the chosen discussion across pages with exact links and capture times', async () => {
  const paths: string[] = []
  const read = async (path: string) => {
    paths.push(path)
    if (path === apiPath) return metadata
    if (path.endsWith('page=1')) return Array.from({ length: 30 }, (_, index) => comment(index + 1))
    return [{ ...comment(31), user: null }]
  }
  const issue = await readGitHubIssue(url + '#issuecomment-31', read)
  assert.equal(issue.url, url)
  assert.equal(issue.comments.nextPage, 2)
  const second = await readGitHubIssueComments(url, issue.comments.nextPage!, read)
  assert.equal(second.nextPage, undefined)
  assert.deepEqual(paths, [apiPath, apiPath + '/comments?per_page=30&page=1', apiPath + '/comments?per_page=30&page=2'])

  const result = issueSource(issue, true, [issue.comments.entries[0], second.entries[0]])
  assert.ok(result.source)
  assert.deepEqual(sourceSchema.parse(result.source), result.source)
  assert.deepEqual(result.source.provenance, { kind: 'github-issue', url, capturedAt: issue.capturedAt })
  assert.match(result.source.text, /no table of contents/)
  assert.match(result.source.text, /issuecomment-1\nAuthor: @reviewer/)
  assert.match(result.source.text, /issuecomment-31\nUpdated: 2026-11-20T09:42:01Z/)
  assert.doesNotMatch(result.source.text, /issuecomment-2\n|Discussion entry 2\n/)
  assert.doesNotMatch(issueSource(issue, false, second.entries).source!.text, /no table of contents/)
  assert.equal(issueSource({ ...issue, body: 'x'.repeat(sourceTextLimit) }, true, []).source, undefined)
  assert.ok(issueSource({ ...issue, body: 'x'.repeat(sourceTextLimit) }, false, second.entries).source)
})

test('Issue readers reject invalid links, mismatched items and cross-issue comments', async () => {
  for (const link of [
    'https://github.com.example.org/team/project/issues/41',
    'https://user:token@github.com/team/project/issues/41',
    'https://github.com/team/project/pull/41',
  ]) await assert.rejects(readGitHubIssue(link, async () => assert.fail('Invalid URLs must not be fetched')), /GitHub issue URL/)
  await assert.rejects(readGitHubIssue(url, async () => ({ ...metadata, html_url: url.replace('project', 'unrelated') })), /different issue/)
  await assert.rejects(readGitHubIssue(url, async () => ({ ...metadata, pull_request: {} })), /Open pull request/)
  await assert.rejects(readGitHubIssueComments(url, 1, async () => [{ ...comment(1), issue_url: apiUrl.replace('/41', '/42') }]), /different issue/)
  await assert.rejects(readGitHubIssueComments(url, 1, async () => [comment(1), comment(1)]), /repeated/)
  const empty = await readGitHubIssue(url, async path => {
    assert.equal(path, apiPath)
    return { ...metadata, body: null, comments: 0 }
  })
  assert.ok(issueSource(empty, false, []).source)
})
