import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { scan, upload, download } from '../scripts/workspace.mjs'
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

test('blocked SDK upload releases its idle wait without an open host source stream', async (t) => {
  const dir = fs.mkdtempSync(fs.realpathSync(os.tmpdir()) + '/blocked-upload-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = dir + '/driver'
  fs.writeFileSync(file, 'trusted driver')
  const manifest = scan(file)
  const opened = t.mock.method(fs, 'createReadStream')
  const abort = new AbortController()
  const entered = Promise.withResolvers()
  const vm = {
    fs: {
      mkdir: async (_, options) => assert.equal(options.signal, abort.signal),
      writeFile: async (_, data, { signal }) => {
        assert.equal(typeof data[Symbol.asyncIterator], 'function')
        entered.resolve()
        await new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason)),
        )
      },
    },
  }
  const transfer = upload(vm, file, manifest.token, abort.signal)
  await entered.promise
  abort.abort(Error('transfer deadline'))
  await assert.rejects(transfer, /transfer deadline/)
  assert.equal(opened.mock.callCount(), 0)
})
test('failed SDK upload after reading a chunk closes its host descriptor', async (t) => {
  const dir = fs.mkdtempSync(fs.realpathSync(os.tmpdir()) + '/interrupted-upload-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = dir + '/driver'
  fs.writeFileSync(file, Buffer.alloc(256 * 1024))
  let input
  const realOpen = fs.createReadStream
  t.mock.method(fs, 'createReadStream', (...args) => (input = realOpen(...args)))
  const vm = {
    fs: {
      mkdir: async () => {},
      writeFile: async (_, data) => {
        for await (const chunk of data) {
          assert(chunk.length > 0)
          throw Error('write interrupted')
        }
      },
    },
  }
  await assert.rejects(upload(vm, file, scan(file).token), /write interrupted/)
  if (!input.closed) await new Promise((resolve) => input.once('close', resolve))
  assert.equal(input.fd, null)
})
test('export cancellation aborts SDK file acquisition and incomplete streams', async (t) => {
  for (const stalled of ['acquire', 'stream']) {
    const dir = fs.mkdtempSync(fs.realpathSync(os.tmpdir()) + '/blocked-export-')
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    for (const sub of ['tmp', 'artifacts']) fs.mkdirSync(dir + '/' + sub)
    const abort = new AbortController()
    const entered = Promise.withResolvers()
    const vm = {
      exec: async (_, { signal }) => {
        assert.equal(signal, abort.signal)
        return { stdout: '1000\nunknown', exitCode: 0 }
      },
      fs: {
        readFileStream: async (_, { signal }) => {
          assert.equal(signal, abort.signal)
          if (stalled === 'acquire') {
            entered.resolve()
            return new Promise((_, reject) =>
              signal.addEventListener('abort', () => reject(signal.reason)),
            )
          }
          return new Readable({
            read() {
              entered.resolve()
            },
          })
        },
      },
    }
    const pending = download(vm, { dir, load() {} }, '/workspace/out', abort.signal)
    await entered.promise
    abort.abort(Error('transfer deadline'))
    await assert.rejects(pending, /deadline|abort/i)
    for (const sub of ['tmp', 'artifacts']) assert.deepEqual(fs.readdirSync(dir + '/' + sub), [])
  }
})
