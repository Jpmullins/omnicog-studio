import { useContext, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ExternalLink, FileSpreadsheet, FileText, Folder, RefreshCw, Search } from 'lucide-react'
import type { AppServer, AppArguments, AppResult } from "@omnicog/core/shared/mcp-apps"
import type { McpSwarmSource } from '../shared/protocol.js'
import { workspaceFileId, workspaceFileKind, workspaceFiles, workspacePayload } from '../shared/google-workspace-files.js'
import type { WorkspaceFile } from '../shared/google-workspace-files.js'
import { McpAttachmentTargetContext, McpEvidenceContext, useMcpApps } from './McpApps.js'
import { Modal } from './Editor.js'

export function GoogleWorkspace({ server }: { server: AppServer }) {
  const { send } = useMcpApps()
  const attach = useContext(McpEvidenceContext)
  const target = useContext(McpAttachmentTargetContext)
  const [query, setQuery] = useState('')
  const [searched, setSearched] = useState('')
  const [files, setFiles] = useState<WorkspaceFile[]>([])
  const [next, setNext] = useState<string>()
  const [loading, setLoading] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<WorkspaceFile>()
  const [reading, setReading] = useState(false)
  const [preview, setPreview] = useState('')
  const [source, setSource] = useState<McpSwarmSource>()
  const [readError, setReadError] = useState('')
  const listing = useRef(0)
  const opening = useRef(0)
  const tools = new Set(server.tools?.map(tool => tool.name))
  const connected = server.status !== 'disconnected' && server.status !== 'connecting'

  async function call(name: string, args: AppArguments): Promise<AppResult> {
    if (!send || !connected || !tools.has(name)) throw new Error('Reconnect Google Workspace to use this feature.')
    return send({ type: 'runTool', serverId: server.id, name, args })
  }

  async function browse(text = '', page?: string) {
    const request = ++listing.current
    setLoading(true); setError('')
    if (!page) { setFiles([]); setNext(undefined); setSearched(text); setLoaded(false) }
    try {
      const result = workspaceFiles(await call(text ? 'drive.search_files' : 'drive.list_recent_files', {
        pageSize: 20, excludeContentSnippets: true, ...(text && { query: text }), ...(page && { pageToken: page }),
      }))
      if (request !== listing.current) return
      setFiles(previous => [...new Map([...(page ? previous : []), ...result.files].map(file => [file.id, file])).values()])
      setNext(result.next); setLoaded(true)
    } catch (cause) { if (request === listing.current) setError((cause as Error).message) }
    finally { if (request === listing.current) setLoading(false) }
  }

  async function open(file: WorkspaceFile) {
    const request = ++opening.current
    setSelected(file); setPreview(''); setSource(undefined); setReadError(''); setReading(true)
    try {
      const result = await call('drive.read_file_content', { fileId: file.id })
      const data = workspacePayload(result)
      if (request !== opening.current) return
      if (data.textFormattingNotSupported || typeof data.fileContent !== 'string' || !data.fileContent.trim()) {
        throw new Error('A text preview is not available for this file. You can open it in Google Drive.')
      }
      const title = typeof data.title === 'string' && data.title.trim() ? data.title : file.title
      setSelected({ ...file, title }); setPreview(data.fileContent)
      if (result.capture && 'source' in result.capture) setSource({ ...result.capture.source, name: ('Google Drive · ' + title).slice(0, 240) })
      else setReadError(result.capture && 'problem' in result.capture ? result.capture.problem : 'This file cannot be attached. Try a smaller file.')
    } catch (cause) { if (request === opening.current) setReadError((cause as Error).message) }
    finally { if (request === opening.current) setReading(false) }
  }

  useEffect(() => {
    if (connected && tools.has('drive.list_recent_files')) void browse()
    return () => { listing.current++; opening.current++ }
  }, [send, server.id, connected])

  return <section className="workspace-browser panel" aria-label="Google Workspace files">
    <div className="workspace-intro"><div><h3>Your files, ready for your swarm</h3>
      <p>Find a file, preview it, and attach it to your task. Your original stays in Google Drive.</p></div><span className="workspace-connected">Connected · Read only</span></div>
    <form className="workspace-search" onSubmit={event => {
      event.preventDefault()
      const text = query.trim(), id = workspaceFileId(text)
      if (id) void open({ id, title: 'Linked Google file' })
      else if (/^https?:\/\//i.test(text)) setError('Paste a Google Docs, Sheets, Slides, or Drive file link.')
      else void browse(text)
    }}>
      <label><span className="sr-only">Search Google Drive or paste a file link</span><Search size={17} aria-hidden="true" />
        <input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search your files or paste a Google link…" maxLength={2000} disabled={!connected} /></label>
      <button className="primary" disabled={!connected || loading || !send}>Search</button>
    </form>
    <div className="workspace-list-heading"><h3>{searched ? 'Search results' : 'Recent files'}</h3>
      {searched ? <button className="plain-link" disabled={loading} onClick={() => { setQuery(''); void browse() }}><ArrowLeft size={14} /> Recent files</button>
        : <button className="icon-button" aria-label="Refresh recent files" disabled={loading || !connected} onClick={() => void browse()}><RefreshCw size={15} /></button>}</div>
    {error && <p className="callout warning" role="alert">{error} <button className="plain-link" disabled={loading} onClick={() => void browse(searched, files.length ? next : undefined)}>Try again</button></p>}
    {loading && <p className="muted" role="status">Finding your files…</p>}
    {!loading && loaded && !files.length && <div className="workspace-empty"><FileText size={24} /><h3>{searched ? 'No matching files' : 'No recent files yet'}</h3>
      <p>{searched ? 'Try another name or paste a link to a file you can access.' : 'Search by name or paste a Google file link above.'}</p></div>}
    <div className="workspace-file-list">{files.map(file => {
      const kind = workspaceFileKind(file), folder = kind === 'Folder'
      const Icon = folder ? Folder : kind === 'Spreadsheet' ? FileSpreadsheet : FileText
      return <div className="workspace-file" key={file.id}><Icon size={22} aria-hidden="true" /><div><strong>{file.title}</strong>
        <small>{kind}{file.ownerName ? ' · ' + file.ownerName : ''}</small></div>
        {folder ? <a className="quiet" href={'https://drive.google.com/drive/folders/' + file.id} target="_blank" rel="noreferrer">Open folder <ExternalLink size={14} /></a>
          : <button className="quiet" disabled={reading || !connected} onClick={() => void open(file)} aria-label={'Preview ' + file.title}>Preview</button>}</div>
    })}</div>
    {next && <button className="quiet" disabled={loading} onClick={() => void browse(searched, next)}>Show more files</button>}
    {selected && <Modal title={selected.title} wide close={() => { opening.current++; setSelected(undefined); setReading(false) }}>
      <div className="provider-form">
        {reading && <p role="status">Opening your file… Approve access if Google asks.</p>}
        {readError && <p className="callout warning" role="alert">{readError}</p>}
        {preview && <><pre className="workspace-preview" aria-label="File preview">{preview}</pre>
          <p className="muted">{target === 'assistant' ? 'Attach a copy to your conversation. Sending a message shares this copy with your chosen AI and saves it in chat history.' : 'Attach a copy to your draft, then describe what you need. Starting the swarm sends this copy to your chosen AI model and saves it in the run history.'}</p></>}
      </div>
      <footer className="modal-footer"><a className="quiet" href={'https://drive.google.com/open?id=' + selected.id} target="_blank" rel="noreferrer">Open in Google <ExternalLink size={14} /></a>
        {readError && !preview && <button className="quiet" disabled={reading} onClick={() => void open(selected)}>Try again</button>}
        <button className="primary" disabled={!source || !attach || reading} onClick={() => {
          if (!source || !attach) return
          const problem = attach(source)
          if (problem) setReadError(problem)
          else setSelected(undefined)
        }}>{target === 'assistant' ? 'Attach to assistant' : 'Attach to swarm'}</button></footer>
    </Modal>}
  </section>
}
