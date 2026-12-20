import path from 'node:path'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { failure } from './common.mjs'
// Runs one command inside the single VM this worker was bound to at launch.
// Binding is a convention: the name and ID come from the environment and are checked on every call.
async function main() {
  const { SANDBOX_LAB_VM_NAME: name, SANDBOX_LAB_VM_ID: id, SANDBOX_LAB_PROJECT: project, SANDBOX_LAB_VM_HOME: home } = process.env
  assert(name && id && project && home, 'VM_UNBOUND: this shell has no bound VM')
  assert(process.argv.length > 2, 'VM_USAGE: sandbox-vm COMMAND [ARGS...]')
  const lab = path.join(import.meta.dirname, 'environment.mjs')
  // The worker's HOME is a fresh empty directory; Sandbox Lab state lives under the real one.
  const env = { ...process.env, SANDBOX_LAB_PROJECT: project, HOME: home }
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [lab, ...args], { env, encoding: 'utf8' }))
  const entry = run('list').items.find((i) => i.name === name)
  assert(entry?.id === id, 'VM_MISMATCH: the bound VM name no longer has the bound ID')
  assert(entry.state === 'running', 'VM_NOT_RUNNING: the bound VM is ' + entry.state)
  const s = run('session', name)
  const code = await new Promise((resolve, reject) => {
    const child = spawn(s.cli, ['exec', '--sock', s.session, '--', ...process.argv.slice(2)], {
      env: { ...process.env, GONDOLIN_SESSIONS_DIR: s.sessionsDir, PATH: path.dirname(process.execPath) + ':' + process.env.PATH },
      stdio: 'inherit',
    })
    // Pass cancellation on so no gondolin exec client is left holding the VM.
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig))
    child.once('error', reject)
    child.once('close', (c, signal) => resolve(c ?? (signal ? 1 : 0)))
  })
  process.exit(code)
}
main().catch(failure)
