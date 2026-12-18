import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { randomUUID, createHash } from 'node:crypto'
import { guard, sha, hash } from './common.mjs'
const secret =
  /^(?:\.sandbox-lab|\.git|\.env.*|\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.npmrc|\.yarnrc.*|\.pypirc|\.netrc|\.git-credentials|\.config|.*\.(?:pem|key|p12|pfx)|id_(?:rsa|dsa|ecdsa|ed25519).*|credentials(?:\.json)?)$/i
export function scan(source) {
  const root = path.resolve(source)
  const files = [],
    excluded = []
  let bytes = 0
  function visit(f) {
    const name = path.relative(path.dirname(root), f)
    if (secret.test(path.basename(f))) {
      excluded.push(name)
      return
    }
    const stat = fs.lstatSync(f)
    assert(!stat.isSymbolicLink() && fs.realpathSync(f) === f, 'Unsafe link: ' + name)
    if (stat.isDirectory()) {
      for (const n of fs.readdirSync(f).sort()) visit(path.join(f, n))
    } else {
      assert(stat.isFile() && stat.nlink === 1, 'Unsupported file: ' + name)
      const fd = fs.openSync(f, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
      try {
        const b = Buffer.alloc(8192)
        if (/-----BEGIN [^\n]*PRIVATE KEY-----/.test(b.toString('utf8', 0, fs.readSync(fd, b)))) {
          excluded.push(name)
          return
        }
      } finally {
        fs.closeSync(fd)
      }
      files.push({ name, size: stat.size, mode: stat.mode & 0o111, hash: hash(f) })
      bytes += stat.size
    }
  }
  assert(root !== '/' && !root.split('/').some((v) => secret.test(v)), 'Sensitive source')
  visit(root)
  const data = { root, files, excluded, bytes }
  return { ...data, token: sha(JSON.stringify(data)) }
}
export async function upload(vm, source, token, signal) {
  signal?.throwIfAborted()
  const m = scan(source)
  assert(m.token === token && m.files.length, 'Run scan and review the exact list first')
  const dest = '/workspace/import-' + randomUUID()
  for (const file of m.files) {
    const f = path.resolve(path.dirname(m.root), file.name),
      target = dest + '/' + file.name
    assert.equal(fs.realpathSync(f), f)
    await vm.fs.mkdir(path.dirname(target), { recursive: true, signal })
    // Gondolin may wait for all execs to exit before consuming its async iterable.
    // Delay opening the host file until it actually claims the transfer slot.
    async function* contents() {
      signal?.throwIfAborted()
      const input = fs.createReadStream(f, {
        flags: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW,
        signal,
      })
      try {
        yield* input
      } finally {
        input.destroy()
      }
    }
    await vm.fs.writeFile(target, contents(), { signal })
    signal?.throwIfAborted()
    if (file.mode) assert.equal((await vm.exec(['chmod', '700', target], { signal })).exitCode, 0)
    assert.equal((await vm.exec(['sha256sum', target], { signal })).stdout.slice(0, 64), file.hash)
  }
  return { dest, bytes: m.bytes, count: m.files.length }
}
export async function download(vm, db, source, signal) {
  signal?.throwIfAborted()
  guard()
  db.load()
  assert(path.isAbsolute(source) && path.normalize(source) === source)
  const meta = await vm.exec(
    [
      'sh',
      '-ec',
      'test -f "$1"; test "$(realpath "$1")" = "$1"; stat -c %s "$1"; sha256sum "$1"',
      'sh',
      source,
    ],
    { signal },
  )
  assert.equal(meta.exitCode, 0, meta.stderr)
  const [length, digest] = meta.stdout.split(/\s+/)
  const available = fs.statfsSync(db.dir)
  assert(
    +length >= 0 && +length < available.bavail * available.bsize - 16777216,
    'Insufficient space',
  )
  const id = randomUUID(),
    tmp = db.dir + '/tmp/' + id,
    dest = db.dir + '/artifacts/' + id + '-' + path.basename(source)
  let size = 0
  const h = createHash('sha256')
  try {
    await pipeline(
      await vm.fs.readFileStream(source, { signal }),
      new Transform({
        transform(chunk, enc, cb) {
          size += chunk.length
          h.update(chunk)
          cb(size > +length ? new Error('Output changed') : null, chunk)
        },
      }),
      fs.createWriteStream(tmp, { flags: 'wx', mode: 0o600 }),
      { signal },
    )
    assert(size === +length && h.digest('hex') === digest, 'Truncated or changed file')
    signal?.throwIfAborted()
    guard()
    db.load()
    fs.linkSync(tmp, dest)
    const result = { dest, sha256: digest, bytes: size }
    db.log(result)
    return result
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}
