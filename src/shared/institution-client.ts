import { institutionControlCommand, institutionRunPageSchema, institutionRunSchema } from "@omnicog/core/shared/institution-control"
import type { InstitutionControlReply } from "@omnicog/core/shared/institution-control"

class ControlError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

type Connection = { origin: string; token: string; abort: AbortController }
async function bodyText(response: Response, limit: number) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('The institution returned an empty response.')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0
  let text = ''
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) return text + decoder.decode()
      size += part.value.byteLength
      if (size > limit) throw new Error('The institution response exceeds the size limit.')
      text += decoder.decode(part.value, { stream: true })
    }
  } finally { await reader.cancel().catch(() => undefined) }
}

export class InstitutionControl {
  private connection?: Connection
  private pending?: Connection

  constructor(private readonly browserOrigin?: string) {}

  disconnect() {
    this.pending?.abort.abort()
    this.pending = undefined
    this.connection?.abort.abort()
    this.connection = undefined
  }

  private async request(connection: Connection, path: string, options?: { json?: string; method: 'POST'; key?: string }, archive = false) {
    const headers: Record<string, string> = { authorization: 'Bearer ' + connection.token,
      accept: archive ? 'application/x-ndjson' : 'application/json' }
    if (options?.json !== undefined) headers['Content-Type'] = 'application/json'
    if (options?.key) headers['Idempotency-Key'] = options.key
    let response: Response
    try {
      response = await fetch(connection.origin + path, {
        method: options?.method, headers, body: options?.json, redirect: 'error', credentials: 'omit',
        signal: AbortSignal.any([connection.abort.signal, AbortSignal.timeout(8000)]),
      })
    } catch { throw new Error('The local institution service did not respond.') }
    const text = await bodyText(response, response.ok && archive ? 32 * 1024 * 1024 : 1024 * 1024)
    const parsed: unknown = archive && response.ok ? text : JSON.parse(text)
    if (!response.ok) {
      const reason = parsed && typeof parsed === 'object' && 'error' in parsed && typeof parsed.error === 'string' ? parsed.error : undefined
      throw new ControlError(response.status, reason?.slice(0, 2048) ?? 'The local institution service rejected the request.')
    }
    return parsed
  }

  async command(input: unknown): Promise<InstitutionControlReply> {
    const command = institutionControlCommand.parse(input)
    if (command.type === 'disconnect') {
      this.disconnect()
      return {}
    }
    if (command.type === 'connect') {
      const { port, token } = command
      const origin = this.browserOrigin ?? (port === undefined ? undefined : 'http://127.0.0.1:' + port)
      if (!origin) throw new Error('Enter the local institution service port.')
      this.pending?.abort.abort()
      const next = { origin, token, abort: new AbortController() }
      this.pending = next
      try {
        const page = institutionRunPageSchema.parse(await this.request(next, '/v1/runs?limit=25'))
        next.abort.signal.throwIfAborted()
        this.connection?.abort.abort()
        this.connection = next
        return { page }
      } finally { if (this.pending === next) this.pending = undefined }
    }
    const connection = this.connection
    if (!connection) throw new Error('Connect to the institution service first.')
    if (command.type === 'list') {
      return { page: institutionRunPageSchema.parse(await this.request(connection, '/v1/runs?limit=25'
        + (command.before ? '&before=' + command.before : ''))) }
    }
    if (command.type === 'launch') {
      if (new TextEncoder().encode(command.configuration).byteLength > 1_000_000) throw new Error('The run configuration exceeds the size limit.')
      return { run: institutionRunSchema.parse(await this.request(connection, '/v1/runs', {
        method: 'POST', key: command.key, json: command.configuration,
      })) }
    }
    const path = '/v1/runs/' + command.id
    if (command.type === 'read') {
      for (let attempt = 0; attempt < 2; attempt++) {
        const run = institutionRunSchema.parse(await this.request(connection, path))
        if (run.id !== command.id) throw new Error('The service returned a different run.')
        if (!run.head || run.head === command.knownHead) return { run }
        try {
          const archive = await this.request(connection, path + '/events?head=' + run.head, undefined, true)
          const { projectOrganizationJournal } = await import("@omnicog/core/runtime/org-observation")
          const observation = projectOrganizationJournal(archive as string, run.head)
          if (observation.id !== run.id) throw new Error('The journal belongs to a different run.')
          return { run, observation: { ...observation, live: run.status === 'running' } }
        } catch (error) { if (!(error instanceof ControlError) || error.status !== 409 || attempt > 0) throw error }
      }
    }
    if (command.type === 'control') return { run: institutionRunSchema.parse(await this.request(connection, path + '/' + command.action, { method: 'POST' })) }
    if (command.type === 'steer' || command.type === 'rule') {
      const { type, id: _id, key, ...input } = command
      return { run: institutionRunSchema.parse(await this.request(connection, path + '/' + (type === 'rule' ? 'ruling' : type), {
        method: 'POST', key, json: JSON.stringify(input),
      })) }
    }
    throw new Error('The institution run changed while its journal was being read.')
  }
}
