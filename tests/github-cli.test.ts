import assert from 'node:assert/strict'
import { chmod, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { authorizeCli } from '../src/desktop/github-cli.js'

const authorizedToken = 'fixture_managed_github_token_123'

test('Built-in GitHub sign-in presents a trusted device code and reads the approved token from a private profile', async () => {
  const root = await mkdtemp(join(tmpdir(), 'merocosm-github-sign-in-'))
  const binary = join(root, 'gh')
  try {
    await writeFile(binary, `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const profile = process.env.GH_CONFIG_DIR;
if (!profile || fs.realpathSync(profile) !== fs.realpathSync(process.cwd()) || (fs.statSync(profile).mode & 0o077) || process.env.GH_TOKEN || process.env.GITHUB_TOKEN) process.exit(2);
const state = path.join(profile, 'token');
if (args[1] === 'login') {
  if (!['--web','--insecure-storage','--clipboard=false','https'].every(flag => args.includes(flag))) process.exit(3);
  console.error('! First copy your one-time code: AAAA-1234');
  console.error('Open this URL to continue in your web browser: https://github.com/login/device');
  fs.writeFileSync(state, '${authorizedToken}');
} else if (args[1] === 'token') {
  console.log(fs.readFileSync(state, 'utf8'));
} else process.exit(4);
`)
    await chmod(binary, 0o700)
    const codes: string[] = []
    const token = await authorizeCli(binary, root, AbortSignal.timeout(5000), code => codes.push(code))
    assert.equal(token, authorizedToken)
    assert.deepEqual(codes, ['AAAA-1234'])
    assert.deepEqual(await readdir(join(root, 'github-sign-in')), [])
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('GitHub sign-in rejects an unexpected device URL and removes canceled profiles', async () => {
  const root = await mkdtemp(join(tmpdir(), 'merocosm-github-cancel-'))
  const binary = join(root, 'gh')
  try {
    const contents = (url: string, pending: boolean) => `#!${process.execPath}
console.error('! First copy your one-time code: AAAA-1234');
console.error('Open this URL to continue in your web browser: ${url}');
${pending ? 'setInterval(() => {}, 1000);' : ''}
`
    await writeFile(binary, contents('https://example.net/login/device', false), { mode: 0o700 })
    await assert.rejects(authorizeCli(binary, root, AbortSignal.timeout(5000), () => assert.fail('Received an untrusted code')), /ended before it was authorized/)
    assert.deepEqual(await readdir(join(root, 'github-sign-in')), [])

    await writeFile(binary, contents('https://github.com/login/device', true))
    const controller = new AbortController()
    await assert.rejects(authorizeCli(binary, root, controller.signal, () => controller.abort()), { name: 'AbortError' })
    assert.deepEqual(await readdir(join(root, 'github-sign-in')), [])
  } finally { await rm(root, { recursive: true, force: true }) }
})
