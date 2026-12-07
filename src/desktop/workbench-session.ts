import { randomUUID } from 'node:crypto'
import { closeSync, openSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { projectOrganizationJournal } from "@omnicog/core/runtime/org-observation"
import { recordingBytes, swarmRecording } from "@omnicog/core/shared/recording"
import { workbenchCommandSchema, workbenchLocation } from '../shared/workbench-session.js'
import type { WorkbenchLocation, WorkbenchReply } from '../shared/workbench-session.js'

export class WorkbenchSession {
  private readonly db: DatabaseSync
  private location?: WorkbenchLocation
  private checkpoint?: string

  constructor(path = ':memory:', private readonly problem?: string) {
    if (path !== ':memory:') closeSync(openSync(path, 'a', 0o600))
    const db = new DatabaseSync(path)
    try {
      db.exec(`
        PRAGMA synchronous = FULL;
        PRAGMA secure_delete = ON;
        CREATE TABLE IF NOT EXISTS location(id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS recordings(id TEXT UNIQUE NOT NULL, title TEXT NOT NULL, source TEXT NOT NULL);
      `)
      this.db = db
      const row = db.prepare('SELECT data FROM location WHERE id = 1').get()
      if (row) {
        const restored = workbenchLocation.safeParse(JSON.parse(String(row.data)))
        if (restored.success) {
          this.location = { ...restored.data, browser: false }
          delete this.location.live
          this.checkpoint = String(row.data)
        }
      }
    } catch (error) {
      db.close()
      throw error
    }
  }

  command(input: unknown): WorkbenchReply {
    const request = workbenchCommandSchema.parse(input)
    switch (request.type) {
      case 'status':
        return { session: {
          location: this.location,
          recordings: this.db.prepare('SELECT id, title FROM recordings ORDER BY rowid DESC').all()
            .map(row => ({ id: String(row.id), title: String(row.title) })),
          ...(this.problem ? { problem: this.problem } : {}),
        } }
      case 'location': {
        const { selected } = request.location
        if (selected.startsWith('recording-') &&
            !this.db.prepare('SELECT 1 FROM recordings WHERE id = ?').get(selected)) return {}
        const checkpoint = JSON.stringify({ ...request.location, browser: false, live: undefined })
        if (checkpoint !== this.checkpoint) {
          this.db.prepare('INSERT OR REPLACE INTO location VALUES (1, ?)').run(checkpoint)
          this.checkpoint = checkpoint
        }
        this.location = request.location
        return {}
      }
      case 'import': {
        return { recording: this.import(request.title, request.text) }
      }
      case 'importJournal': {
        if (Buffer.byteLength(request.text, 'utf8') > recordingBytes) throw new Error('Journals can be at most 32 MiB.')
        const observation = projectOrganizationJournal(request.text)
        const text = JSON.stringify(swarmRecording(observation))
        return { recording: this.import(observation.title, text), text }
      }
      case 'read': {
        const recording = this.db.prepare('SELECT source FROM recordings WHERE id = ?').get(request.id)
        if (!recording) throw new Error('This recording is no longer open.')
        return { text: String(recording.source) }
      }
      case 'close':
        this.removeRecording(request.id)
        return {}
    }
  }

  private import(title: string, text: string) {
    if (Buffer.byteLength(text, 'utf8') > recordingBytes) throw new Error('Recording files can be at most 32 MiB.')
    const id = 'recording-' + randomUUID()
    this.db.prepare('INSERT INTO recordings VALUES (?, ?, ?)').run(id, title, text)
    return { id, title }
  }

  private removeRecording(id: string) {
    const selected = this.location?.selected === id
    if (!selected) {
      this.db.prepare('DELETE FROM recordings WHERE id = ?').run(id)
      return
    }
    this.db.exec('BEGIN')
    try {
      this.db.prepare('DELETE FROM recordings WHERE id = ?').run(id)
      this.db.exec('DELETE FROM location; COMMIT')
      this.location = undefined
      this.checkpoint = undefined
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  closeWindow() {
    if (this.location?.browser) this.location = { ...this.location, browser: false }
  }

  close() {
    this.db.close()
  }
}
