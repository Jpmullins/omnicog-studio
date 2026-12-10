import { request } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'

export function dataDirectory(): string {
  if (process.env.MEROCOSM_DATA_DIR) return process.env.MEROCOSM_DATA_DIR
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Merocosm')
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'Merocosm')
}

export function call<T>(path: string, payload?: unknown, socketPath = join(dataDirectory(), 'merocosm.sock'), timeoutMs = 125_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const input = payload === undefined ? undefined : JSON.stringify(payload)
    const req = request({
      socketPath, path, method: input ? 'POST' : 'GET',
      // The daemon can restart behind the same socket path while the desktop stays open.
      agent: false,
      headers: input ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(input) } : {},
    }, response => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => chunks.push(chunk))
      response.on('error', reject)
      response.on('end', () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString())
          if (response.statusCode === 200) resolve(body)
          else reject(new Error(body.error ?? 'The Merocosm daemon rejected the request.'))
        } catch (cause) {
          reject(cause)
        }
      })
    })
    req.on('error', reject)
    req.setTimeout(timeoutMs, () => req.destroy(new Error('The daemon request timed out.')))
    req.end(input)
  })
}
