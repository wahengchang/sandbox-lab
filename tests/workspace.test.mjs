import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { scan, download } from '../scripts/workspace.mjs'
test('filters secrets and refuses links', () => {
  const p = fs.mkdtempSync(fs.realpathSync(os.tmpdir()) + '/scan-')
  for (const name of ['.env.dev', '.npmrc', 'id_rsa', 'safe'])
    fs.writeFileSync(p + '/' + name, 'data')
  assert.equal(scan(p).files.length, 1)
  fs.symlinkSync('/etc', p + '/link')
  assert.throws(() => scan(p), /Unsafe link/)
  fs.rmSync(p, { recursive: true })
})
test('interrupted reads leave no partial artifact', async () => {
  const dir = fs.mkdtempSync(fs.realpathSync(os.tmpdir()) + '/out-')
  for (const n of ['artifacts', 'tmp']) fs.mkdirSync(dir + '/' + n)
  const vm = {
    exec: async () => ({ exitCode: 0, stdout: '1234\nmissing' }),
    fs: { readFileStream: async () => Readable.from(['short']) },
  }
  await assert.rejects(download(vm, { dir, load() {} }, '/data/result'), /Truncated/)
  for (const n of ['artifacts', 'tmp']) assert.deepEqual(fs.readdirSync(dir + '/' + n), [])
  fs.rmSync(dir, { recursive: true })
})
