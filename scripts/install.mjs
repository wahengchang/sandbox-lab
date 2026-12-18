import fs from 'node:fs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  config,
  doctor,
  ready,
  root,
  atomic,
  cmd,
  hash,
  imageID,
  mkdir,
  home,
  acquire,
  failure,
  checks,
  guard,
  read,
} from './common.mjs'
import { boot, save, stopped } from './engine.mjs'
async function install() {
  try {
    if (!process.argv.includes('--verify')) return doctor()
  } catch {}
  const c = config()
  mkdir(home)
  mkdir(c.cache + '/images')
  const release = acquire()
  let vm, pid
  try {
    if (!fs.existsSync(c.image)) {
      const temp = fs.mkdtempSync(c.cache + '/images/setup-')
      cmd(
        '/usr/bin/curl',
        '-qfsSL',
        '--max-time',
        '300',
        '-o',
        temp + '/image.tgz',
        'https://github.com/earendil-works/gondolin/releases/download/image-alpine-base--0.4.0/gondolin-image-alpine-base-0.4.0-aarch64.tar.gz',
      )
      assert.equal(
        hash(temp + '/image.tgz'),
        'e39e3c0ef8d19da93ef1a3090f208511aebd2156285a00e7bcc22ceab9589610',
      )
      guard()
      mkdir(temp + '/image')
      cmd('tar', '-xzf', temp + '/image.tgz', '-C', temp + '/image')
      fs.renameSync(temp + '/image', c.image)
      fs.rmSync(temp, { recursive: true })
    }
    const runtime = fs.mkdtempSync(home + '/runtime-')
    for (const file of ['package.json', 'package-lock.json'])
      fs.copyFileSync(root + '/' + file, runtime + '/' + file)
    execFileSync(
      'npm',
      ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--cache', c.cache + '/npm'],
      { cwd: runtime },
    )
    const r = { runtime, config: c, cli: runtime + '/node_modules/.bin/gondolin', imageID }
    const dir = fs.mkdtempSync(c.cache + '/smoke-')
    vm = await boot(r, dir + '/first.qcow2')
    pid = vm.getHostPid()
    await vm.fs.writeFile('/workspace/sample', Buffer.from('ok'))
    const test = await vm.exec([
      'sh',
      '-ec',
      'curl -fsS --max-time 20 https://example.com -o /dev/null; curl -sS --max-time 5 -o /dev/null -w "%{http_code}" http://10.0.2.2:49786/',
    ])
    assert.equal(test.stdout, '403', test.stderr)
    await save(r, vm, dir + '/cp.qcow2')
    vm = await boot(r, dir + '/second.qcow2', dir + '/cp.qcow2')
    pid = vm.getHostPid()
    assert.equal(String(await vm.fs.readFile('/workspace/sample')), 'ok')
    await vm.close()
    stopped(pid)
    guard()
    fs.rmSync(dir, { recursive: true })
    r.checks = Object.fromEntries(checks.map((k) => [k, true]))
    r.verified = new Date()
    if (fs.existsSync(ready)) atomic(home + '/previous.json', read(ready))
    atomic(runtime + '/verified.json', r)
    atomic(ready, r)
    return r
  } finally {
    await vm?.close()
    stopped(pid)
    release()
  }
}
install()
  .then((r) => console.log(JSON.stringify(r)))
  .catch(failure)
