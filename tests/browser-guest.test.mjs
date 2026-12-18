import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import {
  CdpPipe,
  parseArgs,
  verifyRenderer,
  verifySandboxStatus,
} from '../scripts/browser-guest.mjs'

const sandboxStatus = {
  url: 'chrome://sandbox/',
  evaluation: 'You are adequately sandboxed.',
  rows: [
    ['Layer 1 Sandbox', 'Namespace'],
    ['PID namespaces', 'Yes'],
    ['Network namespaces', 'Yes'],
    ['Seccomp-BPF sandbox', 'Yes'],
    ['Seccomp-BPF sandbox supports TSYNC', 'Yes'],
  ],
}

const browserStatus = 'Uid:\t1000\t1000\t1000\t1000\nNSpid:\t206\nSeccomp_filters:\t0\n'
const rendererStatus =
  'Uid:\t1000\t1000\t1000\t1000\nNSpid:\t213\t4\nNoNewPrivs:\t1\nSeccomp:\t2\nSeccomp_filters:\t1\n'

test('guest accepts only the fixed operations and targets', () => {
  assert.deepEqual(parseArgs(['check']), { operation: 'check', target: 'local' })
  assert.deepEqual(parseArgs(['run', 'public']), { operation: 'run', target: 'public' })
  for (const args of [[], ['run', 'https://example.org/'], ['run', 'local', 'other'], ['shell']]) {
    assert.throws(() => parseArgs(args), /Usage/)
  }
})

test('guest fails closed without all pinned Chromium sandbox diagnostics', () => {
  assert.equal(verifySandboxStatus(sandboxStatus).namespaceSandbox, true)
  assert.throws(
    () => verifySandboxStatus({ ...sandboxStatus, url: 'https://example.org/' }),
    /sandbox/,
  )
  for (const [name] of sandboxStatus.rows) {
    const rows = sandboxStatus.rows.map((row) => (row[0] === name ? [name, 'No'] : row))
    assert.throws(() => verifySandboxStatus({ ...sandboxStatus, rows }), /sandbox/)
  }
})

test('Linux confirms non-root, PID namespace and a renderer-added seccomp filter', () => {
  assert.deepEqual(verifyRenderer(browserStatus, rendererStatus, 1000), {
    uid: 1000,
    rendererSeccomp: 2,
    rendererAdditionalFilters: 1,
  })
  for (const [from, to] of [
    ['1000\t1000', '1000\t0'],
    ['213\t4', '213'],
    ['NoNewPrivs:\t1', 'NoNewPrivs:\t0'],
    ['Seccomp:\t2', 'Seccomp:\t0'],
    ['Seccomp_filters:\t1', 'Seccomp_filters:\t0'],
  ]) {
    assert.throws(
      () => verifyRenderer(browserStatus, rendererStatus.replace(from, to), 1000),
      /Linux/,
    )
  }
})

test('DevTools uses nul-delimited frames and rejects outstanding work on abort', async () => {
  const writer = new PassThrough()
  const reader = new PassThrough()
  const controller = new AbortController()
  const cdp = new CdpPipe(writer, reader, controller.signal)
  const sent = []
  writer.on('data', (chunk) => sent.push(chunk.toString()))
  const call = cdp.send('Page.navigate', { url: 'about:blank' }, 'page')
  assert.deepEqual(sent, [
    '{"id":1,"method":"Page.navigate","params":{"url":"about:blank"},"sessionId":"page"}\0',
  ])
  reader.write('{"id":1,"res')
  reader.write('ult":{"frameId":"a"}}\0')
  assert.deepEqual(await call, { frameId: 'a' })
  const pending = cdp.send('Target.getTargets')
  controller.abort(new Error('guest stop requested'))
  await assert.rejects(pending, /guest stop requested/)
  await assert.rejects(cdp.send('Target.getTargets'), /guest stop requested/)
  writer.end()
  reader.end()
})
