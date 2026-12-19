import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { plan, launch, parse } from '../scripts/worker-launch.mjs'
const script = new URL('../scripts/worker-launch.mjs', import.meta.url).pathname
const env = {
  PATH: '/usr/bin',
  LANG: 'C',
  HOME: '/Users/real',
  OPENAI_API_KEY: 'secret',
  CLAUDE_CODE_PLUGIN_DIRS: '/plugins',
  CLAUDE_CONFIG_DIR: '/Users/real/.claude',
}
const base = { task: 'hello', run: '/tmp/r', cwd: '/tmp/c', authHome: '/Users/real', env }
const sandbox = (t) => {
  const dir = fs.mkdtempSync(fs.realpathSync(os.tmpdir()) + '/wl-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  for (const d of ['bin', 'tmp', 'auth/.codex', 'auth/.local/share/opencode', 'auth/.gemini/antigravity-cli'])
    fs.mkdirSync(dir + '/' + d, { recursive: true, mode: 0o700 })
  fs.writeFileSync(dir + '/auth/.codex/auth.json', '{}')
  fs.writeFileSync(dir + '/auth/.local/share/opencode/auth.json', '{}')
  fs.writeFileSync(dir + '/auth/.gemini/antigravity-cli/antigravity-oauth-token', '{}')
  return dir
}
const stub = (dir, name, body) =>
  fs.writeFileSync(`${dir}/bin/${name}`, `#!${process.execPath}\n${body}\n`, { mode: 0o755 })
const usePath = (t, dir) => {
  const saved = process.env.PATH
  process.env.PATH = dir + '/bin:' + saved
  t.after(() => (process.env.PATH = saved))
}
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const until = async (fn, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25)))
    if (fn()) return
  assert.fail('condition not reached')
}
const leftovers = (dir) => fs.readdirSync(dir + '/tmp')
const hang = (dir) => `
const fs = require('node:fs')
const g = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
fs.writeFileSync(${JSON.stringify(dir + '/pids')}, process.pid + ' ' + g.pid)
fs.writeFileSync(process.cwd() + '/scratch', 'x')
setInterval(() => {}, 1000)
`
test('claude keeps login but drops settings, plugins and unrelated variables', () => {
  const p = plan({ ...base, cli: 'claude' })
  assert.equal(p.command, 'claude')
  for (const f of ['-p', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence'])
    assert(p.args.includes(f))
  assert.equal(p.args[p.args.indexOf('--setting-sources') + 1], '')
  assert.equal(p.args[p.args.indexOf('--model') + 1], 'sonnet')
  assert.equal(p.args.at(-1), 'hello')
  assert.equal(p.env.CLAUDE_CONFIG_DIR, '/Users/real/.claude')
  assert.equal(p.env.CLAUDE_CODE_PLUGIN_DIRS, undefined)
  assert.equal(p.env.OPENAI_API_KEY, undefined)
})
test('codex and opencode get fresh homes with only the auth file linked', () => {
  const c = plan({ ...base, cli: 'codex', model: 'gpt-x' })
  assert.deepEqual(c.links, [{ from: '/Users/real/.codex/auth.json', to: '/tmp/r/codex/auth.json' }])
  assert.equal(c.env.HOME, '/tmp/r/home')
  assert.equal(c.env.CODEX_HOME, '/tmp/r/codex')
  assert.equal(c.env.OPENAI_API_KEY, undefined)
  for (const a of ['exec', '--ephemeral', '--skip-git-repo-check'])
    assert(c.args.includes(a))
  assert.deepEqual(c.args.slice(-3), ['-m', 'gpt-x', 'hello'])
  const o = plan({ ...base, cli: 'opencode', model: 'opencode/big-pickle' })
  assert.deepEqual(o.args, ['run', '--pure', '-m', 'opencode/big-pickle', 'hello'])
  assert.equal(o.links[0].to, '/tmp/r/data/opencode/auth.json')
  for (const k of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME'])
    assert(o.env[k].startsWith('/tmp/r/'))
})
test('agy gets a fresh home with only its token linked and file token storage forced', () => {
  const p = plan({ ...base, cli: 'agy' })
  assert.deepEqual(p.links, [
    {
      from: '/Users/real/.gemini/antigravity-cli/antigravity-oauth-token',
      to: '/tmp/r/home/.gemini/antigravity-cli/antigravity-oauth-token',
    },
  ])
  assert.equal(p.env.HOME, '/tmp/r/home')
  assert(p.env.SSH_CONNECTION && p.env.SSH_CLIENT)
  for (const a of ['--no-server', '--settings', '-p']) assert(p.args.includes(a))
  assert.equal(p.args[p.args.indexOf('--model') + 1], 'gemini-4-hydrogen-low')
})
test('rejects unsafe input', () => {
  assert.throws(() => plan({ ...base, cli: 'bash' }), /WORKER_CLI/)
  assert.throws(() => plan({ ...base, cli: 'codex', task: '--help' }), /WORKER_TASK/)
  assert.throws(() => plan({ ...base, cli: 'codex', task: ' ' }), /WORKER_TASK/)
  assert.throws(() => plan({ ...base, cli: 'codex', task: 'a\0b' }), /WORKER_TASK/)
  assert.throws(() => plan({ ...base, cli: 'codex', task: 'Review' }), /subcommand/)
  assert.doesNotThrow(() => plan({ ...base, cli: 'claude', task: 'review' }))
  assert.throws(() => plan({ ...base, cli: 'codex', model: '-x' }), /WORKER_MODEL/)
  assert.throws(() => plan({ ...base, cli: 'codex', model: 123 }), /WORKER_MODEL/)
  assert.throws(() => plan({ ...base, cli: 'opencode' }), /WORKER_MODEL/)
})
test('rejects run and cwd directories that are equal, nested or unnormalized', () => {
  for (const [run, cwd] of [
    ['/tmp/x', '/tmp/x'],
    ['/tmp/x', '/tmp/x/'],
    ['/tmp/r', '/tmp/r/sub'],
    ['/tmp/r/sub', '/tmp/r/'],
    ['/tmp/a/../r/sub', '/tmp/r'],
    ['/tmp/r', '/'],
    ['/tmp/r', '/tmp/r/..sub'],
  ])
    assert.throws(() => plan({ ...base, cli: 'codex', run, cwd }), /separate/, run + ' ' + cwd)
})
test('parses flags and refuses unknown ones', () => {
  const o = parse(['run', 'codex', '--task', 'x', '--keep', '--timeout', '5'])
  assert.deepEqual(o.flags, { task: 'x', keep: true, timeout: '5' })
  assert.throws(() => parse(['run', 'codex', '--bogus']), /unknown/)
  assert.throws(() => parse(['run', 'codex', '--task']), /missing/)
})
test('invalid input and missing credentials create no directories, even with keep', async (t) => {
  const dir = sandbox(t)
  fs.rmSync(dir + '/auth/.codex/auth.json')
  const tmpDir = dir + '/tmp'
  const run = (options, extra = {}) => launch(options, { tmpDir, keep: true, ...extra })
  const authHome = dir + '/auth'
  await assert.rejects(run({ cli: 'codex', task: 'x', authHome }), /WORKER_AUTH/)
  await assert.rejects(run({ cli: 'a/b', task: 'x', authHome }), /WORKER_CLI/)
  await assert.rejects(run({ cli: 'claude', task: '-x' }), /WORKER_TASK/)
  await assert.rejects(run({ cli: 'claude', task: 'x' }, { timeoutSeconds: 0 }), /WORKER_TIMEOUT/)
  await assert.rejects(run({ cli: 'agy', task: 'x', authHome: dir + '/none' }), /WORKER_AUTH/)
  assert.deepEqual(leftovers(dir), [])
})
test('codex stub runs in an empty cwd with only a linked credential, then cleans up', async (t) => {
  const dir = sandbox(t)
  const out = dir + '/out.json'
  stub(
    dir,
    'codex',
    `const fs = require('node:fs')
fs.writeFileSync(${JSON.stringify(out)}, JSON.stringify({
  cwd: process.cwd(), entries: fs.readdirSync('.'), home: process.env.HOME,
  codexHome: process.env.CODEX_HOME, key: process.env.OPENAI_API_KEY ?? null,
  linked: fs.lstatSync(process.env.CODEX_HOME + '/auth.json').isSymbolicLink(), args: process.argv.slice(2),
}))
process.exit(3)`,
  )
  usePath(t, dir)
  const saved = process.env.OPENAI_API_KEY
  process.env.OPENAI_API_KEY = 'secret'
  t.after(() => {
    if (saved === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = saved
  })
  const r = await launch(
    { cli: 'codex', task: 'hi', authHome: dir + '/auth' },
    { stdio: 'ignore', tmpDir: dir + '/tmp' },
  )
  assert.equal(r.code, 3)
  const seen = JSON.parse(fs.readFileSync(out, 'utf8'))
  assert.deepEqual(seen.entries, [])
  assert.equal(seen.key, null)
  assert.equal(seen.linked, true)
  assert.equal(seen.args.at(-1), 'hi')
  assert.deepEqual(leftovers(dir), [])
  assert(fs.existsSync(dir + '/auth/.codex/auth.json'))
})
test('agy stub runs in a fresh home with a linked token and no leftovers', async (t) => {
  const dir = sandbox(t)
  stub(
    dir,
    'agy',
    `const fs = require('node:fs')
fs.writeFileSync(${JSON.stringify(dir + '/agy.json')}, JSON.stringify({
  home: process.env.HOME, entries: fs.readdirSync('.'), ssh: !!process.env.SSH_CONNECTION,
  linked: fs.lstatSync(process.env.HOME + '/.gemini/antigravity-cli/antigravity-oauth-token').isSymbolicLink(),
}))`,
  )
  usePath(t, dir)
  const r = await launch(
    { cli: 'agy', task: 'hi', authHome: dir + '/auth' },
    { stdio: 'ignore', tmpDir: dir + '/tmp' },
  )
  assert.equal(r.code, 0)
  const seen = JSON.parse(fs.readFileSync(dir + '/agy.json', 'utf8'))
  assert.deepEqual(seen.entries, [])
  assert.equal(seen.linked, true)
  assert.equal(seen.ssh, true)
  assert.notEqual(seen.home, dir + '/auth')
  assert.deepEqual(leftovers(dir), [])
})
test('keep leaves the directories and reports them', async (t) => {
  const dir = sandbox(t)
  stub(dir, 'codex', 'process.exit(0)')
  usePath(t, dir)
  const r = await launch(
    { cli: 'codex', task: 'hi', authHome: dir + '/auth' },
    { stdio: 'ignore', tmpDir: dir + '/tmp', keep: true },
  )
  assert(fs.existsSync(r.kept.run) && fs.existsSync(r.kept.cwd))

})
test('timeout kills the whole process group and removes the directories', async (t) => {
  const dir = sandbox(t)
  stub(dir, 'codex', hang(dir))
  usePath(t, dir)
  await assert.rejects(
    launch(
      { cli: 'codex', task: 'hi', authHome: dir + '/auth' },
      { timeoutSeconds: 1, stdio: 'ignore', tmpDir: dir + '/tmp' },
    ),
    /WORKER_TIMEOUT/,
  )
  const [worker, grandchild] = fs.readFileSync(dir + '/pids', 'utf8').split(' ').map(Number)
  await until(() => !alive(worker) && !alive(grandchild))
  assert.deepEqual(leftovers(dir), [])
})
test('SIGTERM to the launcher stops the worker tree and cleans up', async (t) => {
  const dir = sandbox(t)
  stub(dir, 'codex', hang(dir))
  const child = spawn(process.execPath, [script, 'run', 'codex', '--task', 'hi', '--timeout', '60'], {
    env: {
      PATH: dir + '/bin:' + process.env.PATH,
      HOME: dir + '/auth',
      TMPDIR: dir + '/tmp',
    },
    stdio: 'ignore',
  })
  t.after(() => child.kill('SIGKILL'))
  const exited = new Promise((resolve) => child.once('close', (code) => resolve(code)))
  await until(() => fs.existsSync(dir + '/pids') && leftovers(dir).length === 2)
  const [worker, grandchild] = fs.readFileSync(dir + '/pids', 'utf8').split(' ').map(Number)
  child.kill('SIGTERM')
  assert.equal(await exited, 143)
  await until(() => !alive(worker) && !alive(grandchild))
  assert.deepEqual(leftovers(dir), [])
})
test('command line rejects bad flags before doing anything', (t) => {
  const dir = sandbox(t)
  const cli = (...args) =>
    spawnSync(process.execPath, [script, ...args], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: dir + '/auth', TMPDIR: dir + '/tmp' },
    })
  for (const args of [
    ['login', 'agy'],
    ['run', 'agy', '--task', 'x', '--root', dir + '/w'],
    ['run', 'codex', '--task', 'x', '--timeout', '0', '--dry-run'],
    ['run', 'codex', '--task', 'x', '--timeout', 'abc', '--dry-run'],
    ['run', 'bash', '--task', 'x', '--dry-run'],
  ]) {
    const r = cli(...args)
    assert.equal(r.status, 1, args.join(' '))
    assert.match(r.stderr, /"ok":false/)
  }
  const ok = cli('run', 'codex', '--task', 'x', '--dry-run')
  assert.equal(ok.status, 0)
  assert.equal(JSON.parse(ok.stdout).command, 'codex')
  assert.deepEqual(leftovers(dir), [])
})
const vmOpts = { name: 'lab', id: 'id-1', project: '/p', home: '/Users/real', config: '/cfg' }
test('vm mode adds the shim and per-CLI tool settings; bound values stay out of the worker env', () => {
  const vm = vmOpts
  const c = plan({ ...base, cli: 'claude', vm, node: '/n/node' })
  assert(c.args.includes('--allowedTools=Bash(sandbox-vm:*)'))
  assert.match(c.args.at(-1), /^You work inside the Linux VM "lab"[\s\S]*Task: hello$/)
  for (const k of ['SANDBOX_LAB_VM_NAME', 'SANDBOX_LAB_VM_ID', 'SANDBOX_LAB_PROJECT', 'SANDBOX_LAB_VM_HOME', 'SANDBOX_LAB_CONFIG'])
    assert.equal(c.env[k], undefined, k)
  assert(c.env.PATH.startsWith('/tmp/r/bin:'))
  assert(plan({ ...base, cli: 'claude', vm, env: {} }).env.PATH === '/tmp/r/bin')
  assert.deepEqual(c.dirs, ['/tmp/r/bin'])
  const w = c.files[0]
  assert.equal(w.to, '/tmp/r/bin/sandbox-vm')
  assert.match(w.content, /^#!\/bin\/sh\nexec \/usr\/bin\/env SANDBOX_LAB_VM_NAME='lab' SANDBOX_LAB_VM_ID='id-1' SANDBOX_LAB_PROJECT='\/p' SANDBOX_LAB_VM_HOME='\/Users\/real' SANDBOX_LAB_CONFIG='\/cfg' '\/n\/node' '.*vm-shim\.mjs' "\$@"\n$/)
  const odd = plan({ ...base, cli: 'claude', vm: { ...vm, name: "it's $x" }, node: "/n/it's/node" })
  assert(odd.files[0].content.includes("SANDBOX_LAB_VM_NAME='it'\\''s $x'"))
  assert(odd.files[0].content.includes("'/n/it'\\''s/node'"))
  const x = plan({ ...base, cli: 'codex', vm })
  assert.deepEqual(x.args.slice(1, 5), ['--ephemeral', '--skip-git-repo-check', '-s', 'danger-full-access'])
  assert(!plan({ ...base, cli: 'codex' }).args.includes('danger-full-access'))
  assert.equal(plan({ ...base, cli: 'claude' }).files.length, 0)
  assert.throws(() => plan({ ...base, cli: 'agy', vm: { name: 'lab' } }), /WORKER_VM/)
  const a = plan({ ...base, cli: 'agy', env: { ...env, SSH_CONNECTION: '10.0.0.1 5 10.0.0.2 22', SSH_CLIENT: '10.0.0.1 5 22' } })
  assert.equal(a.env.SSH_CONNECTION, '127.0.0.1 1 127.0.0.1 22')
  assert.equal(a.env.SSH_CLIENT, '127.0.0.1 1 22')
})
test('vm mode launch creates an executable wrapper in a run directory for claude, then removes it', async (t) => {
  const dir = sandbox(t)
  stub(
    dir,
    'claude',
    `const fs = require('node:fs')
const w = process.env.PATH.split(':')[0] + '/sandbox-vm'
fs.writeFileSync(${JSON.stringify(dir + '/seen.json')}, JSON.stringify({ exec: (fs.statSync(w).mode & 0o111) !== 0, bound: process.env.SANDBOX_LAB_VM_ID ?? null, text: fs.readFileSync(w, 'utf8') }))`,
  )
  usePath(t, dir)
  const r = await launch(
    { cli: 'claude', task: 'hi', vm: vmOpts },
    { stdio: 'ignore', tmpDir: dir + '/tmp' },
  )
  assert.equal(r.code, 0)
  const seen = JSON.parse(fs.readFileSync(dir + '/seen.json', 'utf8'))
  assert.equal(seen.exec, true)
  assert.equal(seen.bound, null)
  assert.match(seen.text, /SANDBOX_LAB_VM_ID='id-1'/)
  assert.deepEqual(leftovers(dir), [])
})
test('the shim refuses to run without a bound VM or a command', () => {
  const shim = new URL('../scripts/vm-shim.mjs', import.meta.url).pathname
  const bare = spawnSync(process.execPath, [shim, 'uname'], { encoding: 'utf8', env: { PATH: process.env.PATH } })
  assert.equal(bare.status, 1)
  assert.match(bare.stderr, /VM_UNBOUND/)
  const bound = { PATH: process.env.PATH, SANDBOX_LAB_VM_NAME: 'x', SANDBOX_LAB_VM_ID: 'y', SANDBOX_LAB_PROJECT: '/p', SANDBOX_LAB_VM_HOME: '/h' }
  const none = spawnSync(process.execPath, [shim], { encoding: 'utf8', env: bound })
  assert.equal(none.status, 1)
  assert.match(none.stderr, /VM_USAGE/)
})
test('the command line rejects an empty --vm value before launching anything', (t) => {
  const dir = sandbox(t)
  const r = spawnSync(process.execPath, [script, 'run', 'claude', '--task', 'x', '--vm', ''], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: dir + '/auth', TMPDIR: dir + '/tmp' },
  })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /VM name is required/)
  assert.deepEqual(leftovers(dir), [])
})
