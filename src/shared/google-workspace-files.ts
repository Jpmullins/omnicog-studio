import type { AppResult } from "@omnicog/core/shared/mcp-apps"

export type WorkspaceFile = { id: string; title: string; mimeType?: string; modifiedTime?: string; ownerName?: string; contentSnippet?: string }
const object = (value: unknown): Record<string, unknown> | undefined => value !== null && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined

export function workspacePayload(result: AppResult): Record<string, unknown> {
  if (result.capture && 'problem' in result.capture && result.tool?.isError) throw new Error(result.capture.problem)
  if (result.tool?.isError) throw new Error('Google could not open this item. Check your access and try again.')
  const structured = object(result.tool?.structuredContent)
  if (structured) return structured
  for (const part of result.tool?.content ?? []) {
    if (part.type !== 'text') continue
    try { const parsed = object(JSON.parse(part.text)); if (parsed) return parsed } catch { /* Other text blocks can contain notices. */ }
  }
  throw new Error('Google returned an unreadable response. Try again or open the file in Google Drive.')
}

export function workspaceFiles(result: AppResult) {
  const payload = workspacePayload(result)
  if (payload.files !== undefined && !Array.isArray(payload.files)) throw new Error('Google returned an unreadable file list.')
  const files: WorkspaceFile[] = []
  for (const value of (payload.files ?? []) as unknown[]) {
    const file = object(value)
    if (!file || typeof file.id !== 'string' || !/^[\w-]+$/.test(file.id) || file.trashed === true) continue
    const item: WorkspaceFile = { id: file.id, title: typeof file.title === 'string' ? file.title : typeof file.name === 'string' ? file.name : 'Untitled file' }
    for (const key of ['mimeType', 'modifiedTime', 'ownerName', 'contentSnippet'] as const) if (typeof file[key] === 'string') item[key] = file[key]
    files.push(item)
  }
  return { files, next: typeof payload.nextPageToken === 'string' ? payload.nextPageToken : undefined }
}

export function workspaceFileKind(file: WorkspaceFile) {
  return file.mimeType === 'application/vnd.google-apps.document' ? 'Document'
    : file.mimeType === 'application/vnd.google-apps.spreadsheet' ? 'Spreadsheet'
    : file.mimeType === 'application/vnd.google-apps.presentation' ? 'Presentation'
    : file.mimeType === 'application/vnd.google-apps.folder' ? 'Folder' : 'File'
}

export function workspaceFileId(value: string) {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || !['docs.google.com', 'drive.google.com'].includes(url.hostname)) return undefined
    const id = /\/(?:d|folders)\/([\w-]+)/.exec(url.pathname)?.[1] ?? url.searchParams.get('id')
    return id && /^[\w-]+$/.test(id) ? id : undefined
  } catch { return undefined }
}
