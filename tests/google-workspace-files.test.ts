import assert from 'node:assert/strict'
import test from 'node:test'
import { workspaceFileId, workspaceFiles, workspacePayload } from '../src/shared/google-workspace-files.js'
import type { AppResult } from "@omnicog/core/shared/mcp-apps"

const result = (value: Record<string, unknown>): AppResult => ({ tool: { content: [], structuredContent: value } })
test('Google file results handle structured and JSON-text responses, pagination, and inaccessible entries', () => {
  const payload = { files: [{ id: 'doc-1', title: 'Project notes', mimeType: 'application/vnd.google-apps.document' },
    { id: 'old', title: 'Deleted', trashed: true }, { id: '<unsafe>', title: 'Invalid' }], nextPageToken: 'next-page' }
  const expected = { files: [{ id: 'doc-1', title: 'Project notes', mimeType: 'application/vnd.google-apps.document' }], next: 'next-page' }
  assert.deepEqual(workspaceFiles(result(payload)), expected)
  assert.deepEqual(workspaceFiles({ tool: { content: [{ type: 'text', text: JSON.stringify(payload) }] } }), expected)
  assert.deepEqual(workspaceFiles(result({})), { files: [], next: undefined })
  assert.throws(() => workspaceFiles(result({ files: 'not a list' })), /unreadable file list/)
  assert.throws(() => workspacePayload({ tool: { isError: true, content: [] }, capture: { problem: 'Google access declined.' } }), /Google access declined/)
  assert.throws(() => workspacePayload({ tool: { content: [{ type: 'text', text: 'not JSON' }] } }), /unreadable response/)
})

test('Google links accept supported file URLs and reject unrelated or executable destinations', () => {
  for (const url of ['https://docs.google.com/document/d/file-123/edit', 'https://docs.google.com/spreadsheets/d/file-123/edit#gid=0',
    'https://docs.google.com/presentation/d/file-123/edit', 'https://drive.google.com/open?id=file-123', 'https://drive.google.com/file/d/file-123/view']) {
    assert.equal(workspaceFileId(url), 'file-123')
  }
  for (const value of ['javascript:alert(1)', 'https://evil.example/d/file-123', 'https://docs.google.com.evil.example/d/file-123',
    'http://docs.google.com/document/d/file-123/edit', 'https://drive.google.com/open?id=<unsafe>']) assert.equal(workspaceFileId(value), undefined)
})
