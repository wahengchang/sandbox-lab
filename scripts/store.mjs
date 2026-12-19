import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { randomBytes, createHmac, randomUUID } from 'node:crypto'
import { cmd, guard, home, mkdir, sha, atomic, read, hash } from './common.mjs'
export function project() {
  let p = process.env.SANDBOX_LAB_PROJECT
  if (!p)
    try {
      p = cmd('git', 'rev-parse', '--show-toplevel')
    } catch {
      p = process.cwd()
    }
  return fs.realpathSync(p)
}
export function store(p, init = false) {
  const dir = p + '/.sandbox-lab',
    file = dir + '/state.json',
    key = home + '/projects/' + sha(p)
  const dirs = ['environments', 'checkpoints', 'artifacts', 'logs', 'tmp']
  const sign = (s) =>
    createHmac('sha256', fs.readFileSync(key)).update(JSON.stringify(s)).digest('hex')
  function write(s, checkStorage = guard) {
    checkStorage()
    validate()
    atomic(file, { ...s, mac: sign(s) })
  }
  function validate() {
    for (const f of [dir, ...dirs.map((d) => dir + '/' + d)]) {
      assert.equal(fs.realpathSync(f), f)
      assert.equal(fs.statSync(f).dev, fs.statSync(p).dev)
    }
  }
  if (!fs.existsSync(dir)) {
    if (!init) return null
    guard()
    assert(!fs.existsSync(key), 'Missing registered workspace. Check project volume.')
    fs.accessSync(p, fs.constants.W_OK)
    let exclude
    try {
      exclude = cmd(
        'git',
        '-C',
        p,
        'rev-parse',
        '--path-format=absolute',
        '--git-path',
        'info/exclude',
      )
    } catch {}
    if (exclude) {
      const relative = path.relative(cmd('git', '-C', p, 'rev-parse', '--show-toplevel'), p)
      assert(!relative.startsWith('../'), 'Project is outside Git root')
      assert(!cmd('git', '-C', p, 'ls-files', '--', '.sandbox-lab'), 'Tracked workspace')
      mkdir(path.dirname(exclude))
      assert.equal(fs.realpathSync(path.dirname(exclude)), path.dirname(exclude))
      fs.appendFileSync(exclude, '\n.sandbox-lab/\n', {
        flag:
          fs.constants.O_CREAT |
          fs.constants.O_APPEND |
          fs.constants.O_WRONLY |
          fs.constants.O_NOFOLLOW,
      })
      cmd('git', '-C', p, 'check-ignore', '.sandbox-lab/state.json')
    }
    fs.mkdirSync(dir, { mode: 0o700 })
    for (const d of dirs) mkdir(dir + '/' + d)
    mkdir(home + '/projects')
    fs.writeFileSync(key, randomBytes(32), { flag: 'wx', mode: 0o600 })
    write({ project: p, items: [] })
  }
  validate()
  function load() {
    validate()
    assert.equal(fs.realpathSync(file), file)
    const { mac, ...s } = read(file)
    assert(s.project === p && sign(s) === mac, 'Untrusted project index')
    return s
  }
  function withIndex(fn, checkStorage = guard, owner) {
    checkStorage()
    const lock = dir + '/index.lock'
    try {
      fs.mkdirSync(lock)
    } catch (error) {
      if (error.code === 'EEXIST') throw Error('Project index lock is held', { cause: error })
      throw error
    }
    const created = fs.lstatSync(lock)
    const receipt = lock + '/owner.json'
    try {
      if (owner) fs.writeFileSync(receipt, JSON.stringify(owner), { flag: 'wx', mode: 0o600 })
      const s = load()
      return fn(s, () => write(s, checkStorage))
    } finally {
      const current = fs.lstatSync(lock, { throwIfNoEntry: false })
      if (current?.isDirectory() && current.dev === created.dev && current.ino === created.ino) {
        if (owner && fs.existsSync(receipt)) fs.unlinkSync(receipt)
        fs.rmdirSync(lock)
      }
    }
  }
  function change(fn) {
    return withIndex((s, commit) => {
      const result = fn(s)
      commit()
      return result
    })
  }
  function log(data, checkStorage = guard) {
    checkStorage()
    validate()
    atomic(dir + '/logs/' + Date.now() + '-' + randomUUID() + '.json', { at: new Date(), ...data })
  }
  function disk(rel) {
    const f = path.resolve(dir, rel)
    assert(
      f.startsWith(dir + '/') &&
        fs.realpathSync(f) === f &&
        fs.lstatSync(f).isFile() &&
        fs.statSync(f).nlink === 1,
    )
    return f
  }
  return { dir, load, change, disk, log, withIndex }
}
export function item(s, name) {
  const it = s.items.find((x) => x.name === name)
  assert(it, 'Unknown environment or snapshot')
  return it
}
export function launchSource(state, name, baseName, request) {
  const existing = state.items.find((entry) => entry.name === name)
  const snapshot = baseName ? item(state, baseName) : null
  if (request) {
    assert(
      ['cold', 'build', 'branch', 'resume'].includes(request.mode) &&
        /^[0-9a-f-]{36}$/.test(request.token),
      'Browser start precondition',
    )
    if (request.mode !== 'resume') assert(!existing, 'Browser start precondition')
    if (request.mode === 'resume' || request.mode === 'branch') {
      const source = snapshot || existing
      assert(
        source && source.state === 'stopped' &&
          source.id === request.expected?.id && source.hash === request.expected.hash,
        'Browser start precondition',
      )
    }
  }
  if (existing)
    assert(!baseName && existing.kind === 'environment' && existing.state === 'stopped', 'Cannot start in this state')
  if (snapshot)
    assert(snapshot.kind === 'snapshot' && snapshot.state === 'stopped', 'Snapshot is unavailable')
  return { existing, snapshot }
}
export function add(s, name, kind = 'environment') {
  assert(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/.test(name || ''), 'Invalid name')
  assert(s.items.length < 5, 'Quota full')
  assert(!s.items.some((i) => i.name === name), 'Name already used')
  const it = { id: randomUUID(), name, kind, state: 'stopped', updated: new Date() }
  s.items.push(it)
  return it
}
export function verified(db, it) {
  const f = db.disk(it.disk)
  assert.equal(hash(f), it.hash, 'Disk integrity mismatch')
  return f
}
