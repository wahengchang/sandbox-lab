import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
export const home = path.resolve(
  process.env.SANDBOX_LAB_CONFIG || path.join(os.homedir(), '.config/sandbox-lab'),
)
export const root = path.dirname(import.meta.dirname),
  ready = home + '/readiness.json'
export const imageID = '9ec8f6c5-bd1f-5ac8-9bc2-2efd531c2359'
export const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'))
export const cmd = (f, ...args) =>
  execFileSync(f, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
export const sha = (data) => createHash('sha256').update(data).digest('hex')
export const hash = (f) => cmd('/usr/bin/shasum', '-a', '256', '--', f).slice(0, 64)
export const mkdir = (p) => fs.mkdirSync(p, { recursive: true, mode: 0o700 })
export function atomic(f, data) {
  const t = f + '.' + randomUUID()
  fs.writeFileSync(t, JSON.stringify(data, null, 2), { flag: 'wx', mode: 0o600, flush: true })
  fs.renameSync(t, f)
}
export function guard() {
  const loc = os.homedir() + '/.config/mac-sandbox-lab/location.json'
  if (!fs.existsSync(loc)) {
    if (fs.existsSync(ready)) {
      const saved = read(ready)
      assert(
        saved.config?.cache === home + '/cache',
        'LAB_UNAVAILABLE: restore external cache binding',
      )
    }
    return null
  }
  const b = read(loc)
  const xml = cmd('/usr/sbin/diskutil', 'info', '-plist', b.volume_uuid)
  const v = JSON.parse(
    execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], { input: xml }),
  )
  const p = path.resolve(v.MountPoint, b.relative_path)
  assert(
    v.VolumeUUID === b.volume_uuid &&
      v.Internal === false &&
      v.WritableVolume &&
      p.startsWith(v.MountPoint + '/') &&
      fs.realpathSync(p) === p &&
      fs.statSync(p).dev === fs.statSync(v.MountPoint).dev &&
      !fs.lstatSync(p + '/.lab-root').isSymbolicLink(),
    'LAB_UNAVAILABLE',
  )
  assert.deepEqual(read(p + '/.lab-root'), b)
  fs.accessSync(p, fs.constants.W_OK)
  return p
}
export function sessionDirectory() {
  const dir =
    process.env.GONDOLIN_SESSIONS_DIR ??
    path.join(
      process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'),
      'gondolin',
      'sessions',
    )
  assert(
    path.isAbsolute(dir) && Buffer.byteLength(dir + '/' + randomUUID() + '.sock') < 104,
    'Session socket path too long or relative. Set GONDOLIN_SESSIONS_DIR to a short private directory for both the manager and CLI. See troubleshooting.',
  )
  if (fs.existsSync(dir)) {
    const stat = fs.lstatSync(dir)
    assert(
      stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o022),
      'Session directory must be owned by you and not group or world writable',
    )
  }
  return dir
}
export function config() {
  sessionDirectory()
  const lab = guard(),
    cache = lab ? lab + '/cache' : home + '/cache'
  let qemu
  try {
    qemu = cmd('/usr/bin/which', 'qemu-img')
  } catch {
    throw Error('qemu-img unavailable. Install QEMU or add its bin directory to PATH.')
  }
  assert(
    process.platform === 'darwin' &&
      process.arch === 'arm64' &&
      Number(cmd('sw_vers', '-productVersion').split('.')[0]) >= 14,
    'Requires Apple Silicon and macOS 14+',
  )
  const [major, minor] = process.versions.node.split('.').map(Number)
  assert(major > 22 || (major === 22 && minor >= 19), 'Use Node 22.19+')
  const lock = hash(root + '/package-lock.json')
  return {
    node: process.version,
    host: os.hostname(),
    arch: process.arch,
    os: os.release(),
    qemu,
    qemuVersion: cmd(qemu, '--version').split('\n')[0],
    cache,
    image: cache + '/images/' + imageID,
    lock,
  }
}
export const checks = ['image', 'boot', 'file', 'isolation', 'https', 'restore', 'cleanup']
export function doctor() {
  const expected = config()
  assert(fs.existsSync(ready), 'Run install.mjs for the first-use checks')
  const r = read(ready)
  assert(
    r.runtime.startsWith(home + '/runtime-') &&
      r.cli === r.runtime + '/node_modules/.bin/gondolin' &&
      r.imageID === imageID,
    'Unexpected runtime or image. Run install.mjs',
  )
  assert(
    JSON.stringify(r.config) === JSON.stringify(expected),
    'Configuration changed. Run install.mjs',
  )
  assert(
    checks.every((k) => r.checks[k]) &&
      fs.existsSync(r.cli) &&
      fs.existsSync(expected.image + '/manifest.json') &&
      hash(expected.image + '/manifest.json') === manifestHash &&
      Object.values(read(expected.image + '/manifest.json').assets).every((n) =>
        fs.existsSync(expected.image + '/' + n),
      ),
    'Incomplete readiness. Run install.mjs',
  )
  return r
}
export function sdk(runtime) {
  return import(createRequire(runtime + '/package.json').resolve('@earendil-works/gondolin'))
}
const manifestHash = 'ec3be2b2d807030ecb223675a9b7d2c97b6392ddbb230286f3b38dc6969e9e75'
export function verify(image) {
  assert.equal(hash(image + '/manifest.json'), manifestHash)
  const m = read(image + '/manifest.json')
  for (const [key, name] of Object.entries(m.assets)) {
    const f = image + '/' + name
    assert.equal(fs.realpathSync(f), f)
    assert.equal(hash(f), m.checksums[key])
  }
}
export function acquire() {
  const lock = '/private/tmp/sandbox-lab-machine-v1'
  try {
    fs.mkdirSync(lock, { mode: 0o700 })
  } catch (e) {
    if (e.code === 'EEXIST')
      throw Error(
        'Machine busy or previous shutdown unconfirmed. Check list and recovery instructions.',
      )
    throw e
  }
  const token = randomUUID(),
    file = lock + '/owner'
  atomic(file, {
    pid: process.pid,
    token,
    started: cmd('ps', '-p', String(process.pid), '-o', 'lstart='),
  })
  return Object.assign(
    () => {
      assert.equal(read(file).token, token)
      fs.unlinkSync(file)
      fs.rmdirSync(lock)
    },
    { token },
  )
}
export function failure(e) {
  console.error(
    JSON.stringify({
      ok: false,
      error: e.message,
      detail: e.stderr?.toString().slice(-500),
      next: 'Check prerequisites, storage and active sessions. Preserve disks on failure.',
    }),
  )
  process.exitCode = 1
}
