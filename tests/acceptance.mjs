// Run manually in a disposable project after bootstrap, with no active managed VM.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { guard } from '../scripts/common.mjs'
const exec = promisify(execFile)
const parent = process.env.LAB_PROJECT_PARENT
assert(parent && fs.realpathSync(parent) === parent && parent.startsWith('/'))
guard()
const project = fs.mkdtempSync(parent + '/acceptance-')
const cli = import.meta.dirname + '/../scripts/environment.mjs'
const call = async (...args) =>
  JSON.parse(
    (await exec(process.execPath, [cli, ...args], { cwd: project, timeout: 120000 })).stdout,
  )
const guest = async (script) => {
  const { cli, session } = await call('session', 'test')
  return (
    await exec(cli, ['exec', '--sock', session, '--', 'sh', '-ec', script], { timeout: 60000 })
  ).stdout.trim()
}
await exec('git', ['init', '-q', project])
const host = Object.values(os.networkInterfaces())
  .flat()
  .find(
    (x) =>
      !x.internal &&
      x.family === 'IPv4' &&
      /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(x.address),
  )?.address
assert(host, 'Private host address required for local canary')
let hits = 0
const canary = net.createServer((c) => {
  hits++
  c.destroy()
})
await new Promise((resolve, reject) => canary.on('error', reject).listen(0, host, resolve))
const target = 'http://' + host + ':' + canary.address().port + '/'
async function network() {
  await guest(
    'cd /workspace; python3 -c \'from http.server import BaseHTTPRequestHandler,HTTPServer\nclass Redirect(BaseHTTPRequestHandler):\n def do_GET(self):\n  self.send_response(302); self.send_header("Location","' +
      target +
      '"); self.end_headers()\nHTTPServer(("127.0.0.1",8126),Redirect).serve_forever()\' </dev/null >/tmp/redirect.log 2>&1 &',
  )
  assert.equal(
    await guest('curl -fsS -o /dev/null --max-time 12 -w "%{http_code}" https://example.com'),
    '200',
  )
  for (const url of [target, 'http://127.0.0.1:8126/', 'http://10.0.2.2:49786/']) {
    assert.equal(
      await guest('curl -sS -L --max-time 8 -o /dev/null -w "%{http_code}" ' + url),
      '403',
    )
  }
  assert.equal(hits, 0)
}
console.log('Project', project)
try {
  const first = await call('start', 'test')
  await network()
  await guest(
    'cd /workspace; echo passed >test; python3 -m http.server 8172 </dev/null >/tmp/web.log 2>&1 &',
  )
  assert.equal(
    await guest('curl -fsS --retry 4 --retry-connrefused http://127.0.0.1:8172/test'),
    'passed',
  )
  const occupied = net.createServer()
  await new Promise((resolve) => occupied.listen(0, '127.0.0.1', resolve))
  try {
    for (let i = 0; i < 2; i++) {
      const { url } = await call('preview', 'test', '8172')
      assert.equal(new URL(url).hostname, '127.0.0.1')
      assert.notEqual(+new URL(url).port, occupied.address().port)
      assert.equal((await (await fetch(url + '/test')).text()).trim(), 'passed')
      await call('revoke', 'test')
      await assert.rejects(fetch(url + '/test', { signal: AbortSignal.timeout(2000) }))
    }
  } finally {
    occupied.close()
  }
  const work = guest('sleep 5; echo ok')
  await new Promise((resolve) => setTimeout(resolve, 1400))
  await assert.rejects(call('stop', 'test'), /CLI still connected/)
  assert.equal(await work, 'ok')
  await call('stop', 'test')
  await assert.rejects(exec(first.cli, ['exec', '--sock', first.session, '--', 'true']))
  const next = await call('start', 'test')
  assert.notEqual(first.session, next.session)
  await network()
  const artifact = await call('export', 'test', '/workspace/test')
  assert.equal(fs.readFileSync(artifact.dest, 'utf8'), 'passed\n')
  await call('stop', 'test')
  await call('snapshot', 'test', 'gold')
  fs.mkdirSync(project + '/nested')
  const list = JSON.parse(
    (await exec(process.execPath, [cli, 'list'], { cwd: project + '/nested' })).stdout,
  )
  assert.equal(list.project, project)
  assert.equal(list.remaining, 3)
  assert.equal((await exec('git', ['status', '--porcelain'], { cwd: project })).stdout, '')
  for (const it of list.items) await call('delete', it.name, it.id)
  assert(fs.existsSync(artifact.dest))
  console.log(
    'PASS: redirects, canary, preview, active command, stale session, checkpoint, export, quota, subdirectory and cleanup',
  )
} finally {
  canary.close()
  if ((await call('list')).items.some((i) => i.state === 'running')) await call('stop', 'test')
}
