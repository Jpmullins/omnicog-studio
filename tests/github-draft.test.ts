import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { draftDefaultBase, draftReceipt, previewGitHubDraft } from '../src/desktop/github-draft.js'

const baseSha = 'a'.repeat(40)
const headSha = 'b'.repeat(40)
const laterSha = 'c'.repeat(40)
const repository = 'team/project'
const head = 'codex/patched-files'
const draft = { base: 'main', title: 'Prepare verified changes', body: 'One tested change.' }

test('Draft previews compare exact published IDs and reject a checkout that differs from GitHub', async () => {
  const compared: string[] = []
  const read = async (path: string) => {
    if (path === '/repos/team/project') return { full_name: repository, default_branch: draft.base }
    if (path === '/repos/team/project/branches/main') return { name: draft.base, commit: { sha: baseSha } }
    if (path === '/repos/team/project/branches/codex%2Fpatched-files') return { name: head, commit: { sha: headSha } }
    compared.push(path)
    return { base_commit: { sha: baseSha }, status: 'ahead', ahead_by: 3,
      files: [{ filename: 'src/app.ts', status: 'modified', additions: 2, deletions: 1 }] }
  }
  assert.equal(await draftDefaultBase(repository, read), 'main')
  await assert.rejects(draftDefaultBase(repository, async () => ({ full_name: 'team/other', default_branch: 'main' })), /different repository/)
  await assert.rejects(previewGitHubDraft(repository, head, laterSha, draft, read), /published branch differs/)
  assert.deepEqual(compared, [])
  assert.deepEqual(await previewGitHubDraft(repository, head, headSha, draft, read), {
    ...draft, repository, head, headSha, baseSha, commitsAhead: 3,
    files: [{ path: 'src/app.ts', status: 'modified', additions: 2, deletions: 1 }],
  })
  assert.deepEqual(compared, [`/repos/team/project/compare/${baseSha}...${headSha}?per_page=1`])
})

test('Draft receipts preserve the actual revisions and detect a branch that moved during creation', async () => {
  const preview = { ...draft, id: randomUUID(), repository, head, headSha, baseSha, commitsAhead: 3, files: [] }
  const response = {
    number: 44, title: draft.title, draft: true,
    head: { ref: head, sha: headSha, repo: { full_name: repository } },
    base: { ref: draft.base, sha: baseSha, repo: { full_name: repository } },
  }
  assert.equal(draftReceipt(preview, response).url, 'https://github.com/team/project/pull/44')
  assert.equal(draftReceipt(preview, response).revisionsMatch, true)
  const moved = draftReceipt(preview, { ...response, head: { ...response.head, sha: laterSha } })
  assert.equal(moved.revisionsMatch, false)
  assert.equal(moved.headSha, laterSha)
  assert.equal(draftReceipt(preview, { ...response, draft: false }, true).existing, true)
  assert.throws(() => draftReceipt(preview, { ...response, head: { ...response.head, repo: { full_name: 'another/project' } } }), /different target/)
})
