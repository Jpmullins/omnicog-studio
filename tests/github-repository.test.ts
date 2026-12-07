import assert from 'node:assert/strict'
import test from 'node:test'
import { createGitHubRepository } from '../src/desktop/github-repository.js'

test('Creating a repository uses authenticated JSON with a README, preserving selected visibility', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    assert.equal(url, 'https://api.github.com/user/repos')
    assert.equal(options?.method, 'POST')
    assert.equal(options?.redirect, 'error')
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer fixture-key')
    assert.deepEqual(JSON.parse(String(options?.body)), { name: 'new-project', description: 'Swarm board', private: true, auto_init: true })
    return Response.json({ full_name: 'user/new-project', description: 'Swarm board', html_url: 'https://github.com/user/new-project', clone_url: 'https://github.com/user/new-project.git', private: true }, { status: 201 })
  })
  assert.equal((await createGitHubRepository({ name: 'new-project', description: 'Swarm board', private: true }, 'fixture-key')).name, 'user/new-project')
})

test('Repository creation reports uncertain publication and permission failures without leaking credentials', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('request body with sensitive token') })
  await assert.rejects(createGitHubRepository({ name: 'new', description: '', private: true }, 'fixture-key'), /Check your GitHub repositories before retrying/)
  t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'private server details' }, { status: 403 }))
  await assert.rejects(createGitHubRepository({ name: 'new', description: '', private: true }, 'fixture-key'), /HTTP 403.*create repositories/)
})
