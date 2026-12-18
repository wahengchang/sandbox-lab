import assert from 'node:assert/strict'
import net from 'node:net'
import { randomUUID } from 'node:crypto'
import { store, item, add, verified } from './store.mjs'
import { boot, save, stopped, budget } from './engine.mjs'
import { upload, download } from './workspace.mjs'
import { doctor, acquire, hash, sessionDirectory } from './common.mjs'
const [p, name, baseName, browserOptions] = process.argv.slice(2)
const socket = '/private/tmp/sl-' + randomUUID() + '.sock',
  idle = 1800000
let db,
  r,
  release,
  vm,
  pid,
  server,
  timer,
  preview,
  until,
  last,
  busy = false,
  closing = false,
  registered = false
function update(fields) {
  return db.change((s) => Object.assign(item(s, name), fields, { updated: new Date() }))
}
function clients() {
  const clients = vm.sessionIpc?.clients
  assert(clients instanceof Set, 'Unable to inspect pinned IPC clients')
  return clients.size
}
async function revoke() {
  if (preview) {
    await preview.close()
    vm.ingressAccess = null
  }
  preview = null
  until = 0
}
async function finish(reason) {
  assert(!clients(), 'CLI still connected')
  closing = true
  clearInterval(timer)
  vm.sessionIpc.server.close()
  const it = update({ state: 'saving', pending: 'environments/' + randomUUID() + '.qcow2' })
  await revoke()
  const dest = db.dir + '/' + it.pending
  await save(r, vm, dest)
  const digest = hash(dest)
  const history = it.history || []
  if (it.disk) history.push({ disk: it.disk, hash: it.hash })
  const result = update({
    history,
    state: 'stopped',
    disk: it.pending,
    hash: digest,
    working: null,
    pending: null,
    session: null,
    socket: null,
    runner: null,
    reason,
    lastActivity: new Date(last),
    elapsedMs: Date.now() - Date.parse(it.startedAt),
  })
  server.close()
  release()
  registered = false
  release = null
  db.log(result)
  return result
}
async function fail(e) {
  closing = true
  clearInterval(timer)
  server?.close()
  try {
    await revoke()
    await vm?.close()
    stopped(pid)
    if (registered) update({ state: 'recovery', error: e.message })
    release?.()
  } catch {}
  if (process.connected) process.send({ error: e.message })
  process.exitCode = 1
}
async function handle({ op, id, args }) {
  assert(!busy && !closing, 'Busy or saving')
  assert(vm.id === id && item(db.load(), name).session === id, 'Invalid session')
  busy = true
  try {
    if (op === 'stop') return await finish('requested')
    if (op === 'session') return { session: vm.id, cli: r.cli, sessionsDir: sessionDirectory() }
    if (op === 'import' || op === 'export') {
      // Only browser jobs opt in. Existing general-purpose transfers may be large.
      const signal = browserOptions ? AbortSignal.timeout(45_000) : undefined
      try {
        if (op === 'import') return await upload(vm, args[0], args[1], signal)
        return await download(vm, db, args[0], signal)
      } catch (e) {
        if (signal?.aborted) throw Error('Browser transfer timed out')
        throw e
      }
    }
    if (op === 'revoke') {
      await revoke()
      return { revoked: true }
    }
    if (op === 'preview' || op === 'extend') {
      if (op === 'preview') {
        const port = Number(args[0])
        assert(Number.isInteger(port) && port > 0 && port <= 65535)
        assert(!preview, 'Revoke existing preview first')
        vm.setIngressRoutes([{ prefix: '/', port, stripPrefix: true }])
        preview = await vm.enableIngress({
          listenHost: '127.0.0.1',
          allowWebSockets: false,
          hooks: { isAllowed: (info) => info.route.port === port && info.clientIp === '127.0.0.1' },
        })
      }
      assert(preview, 'No preview')
      until = Math.max(Date.now(), until || 0) + idle
      return { url: preview.url, expires: new Date(until) }
    }
    throw Error('Unknown action')
  } finally {
    last = Date.now()
    busy = false
  }
}
async function start() {
  process.umask(0o077)
  r = doctor()
  release = acquire()
  budget(r.config.cache, p)
  db = store(p, true)
  const working = 'environments/' + randomUUID() + '.qcow2'
  let base
  db.change((s) => {
    let it = s.items.find((x) => x.name === name)
    const request = browserOptions ? JSON.parse(browserOptions) : null
    if (request) {
      const candidate = baseName ? s.items.find((x) => x.name === baseName) : it
      assert(
        ['cold', 'build', 'branch', 'resume'].includes(request.mode) &&
          /^[0-9a-f-]{36}$/.test(request.token),
        'Browser start precondition',
      )
      if (request.mode !== 'resume') assert(!it, 'Browser start precondition')
      if (request.mode === 'resume' || request.mode === 'branch') {
        assert(
          candidate &&
            candidate.state === 'stopped' &&
            candidate.id === request.expected?.id &&
            candidate.hash === request.expected.hash,
          'Browser start precondition',
        )
      }
    }
    if (it) {
      assert(
        !baseName && it.kind === 'environment' && it.state === 'stopped',
        'Cannot start in this state',
      )
      if (it.disk) base = verified(db, it)
      else if (it.base)
        base = verified(
          db,
          s.items.find((x) => x.id === it.base),
        )
    } else {
      it = add(s, name)
      if (baseName) {
        const snap = item(s, baseName)
        assert(snap.kind === 'snapshot' && snap.state === 'stopped', 'Snapshot is unavailable')
        base = verified(db, snap)
        it.base = snap.id
      }
    }
    if (request) it.browserJobToken = request.token
    else delete it.browserJobToken
    Object.assign(it, {
      working,
      state: 'starting',
      manager: process.pid,
      owner: release.token,
      socket,
    })
  })
  registered = true
  vm = await boot(r, db.dir + '/' + working, base)
  pid = vm.getHostPid()
  clients()
  // This adapter is specific to the pinned SDK. Observe short commands between ticks.
  vm.sessionIpc.server.on('connection', (client) => {
    last = Date.now()
    client.once('close', () => {
      last = Date.now()
    })
  })
  server = net.createServer((conn) => {
    let line = ''
    conn.setEncoding('utf8')
    conn.on('error', () => {})
    conn.on('data', function receive(b) {
      line += b
      if (!line.includes('\n')) return
      conn.off('data', receive)
      if (closing || busy) {
        conn.end(JSON.stringify({ error: 'Busy or saving' }))
        return
      }
      Promise.resolve()
        .then(() => handle(JSON.parse(line)))
        .then((data) => conn.end(JSON.stringify(data)))
        .catch((e) => {
          conn.end(JSON.stringify({ error: e.message }))
          if (closing) fail(e)
        })
    })
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(socket, resolve))
  const it = update({
    state: 'running',
    session: vm.id,
    runner: pid,
    startedAt: new Date(),
    sessionsDir: sessionDirectory(),
    error: null,
  })
  db.log(it)
  last = Date.now()
  timer = setInterval(async () => {
    if (busy || closing) return
    try {
      if (clients()) last = Date.now()
      if (preview && Date.now() >= until) {
        busy = true
        try {
          await revoke()
        } finally {
          busy = false
        }
      }
      if (!preview && Date.now() - last >= idle) await finish('idle')
    } catch (e) {
      await fail(e)
    }
  }, 1000)
  process.send({ ...it, cli: r.cli })
}
start().catch(fail)
