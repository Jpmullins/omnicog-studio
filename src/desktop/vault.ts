import { safeStorage } from 'electron'
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'

export class Vault {
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly path: string) {}

  available(): boolean {
    return safeStorage.isEncryptionAvailable()
      && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
  }

  private async read(): Promise<Record<string, string>> {
    try {
      return JSON.parse(await readFile(this.path, 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw error
    }
  }

  async get(id: string): Promise<string> {
    if (!this.available()) return ''
    const value = (await this.read())[id]
    return value ? safeStorage.decryptString(Buffer.from(value, 'base64')) : ''
  }

  async update(id: string, secret: string): Promise<boolean> {
    const available = this.available()
    const update = this.queue.then(async () => {
      const data = await this.read()
      if (secret && available) data[id] = safeStorage.encryptString(secret).toString('base64')
      else delete data[id]
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
      await writeFile(this.path + '.new', JSON.stringify(data), { mode: 0o600 })
      await rename(this.path + '.new', this.path)
    })
    this.queue = update.catch(() => undefined)
    await update
    return available
  }
}
