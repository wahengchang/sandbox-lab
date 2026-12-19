import assert from 'node:assert/strict'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { cmd, doctor, guard, hash, imageID, read, sdk, verify } from './common.mjs'
import { item, verified } from './store.mjs'
import { stopped } from './engine.mjs'

export function unused(file) {
  const result = spawnSync('/usr/sbin/lsof', ['-nP', '-t', file], {
    encoding: 'utf8',
    timeout: 5000,
  })
  if (result.error?.code === 'ETIMEDOUT') throw Error('Disk open-file check timed out')
  if (result.error || result.signal || result.stderr) throw Error('Disk open-file check failed')
  if (result.stdout && /^[0-9]+(?:\n[0-9]+)*\n?$/.test(result.stdout))
    throw Error('Disk is open')
  assert(result.status === 1 && !result.stdout && !result.stderr, 'Cannot prove disk is closed')
}
function recoverable(it, id) {
  assert(it.state !== 'deleting', 'Deletion pending. Retry delete with the original ID.')
  assert(it.id === id && it.state !== 'stopped' && it.kind === 'environment', 'Check environment and ID')
}
export async function recover(db, name, id) {
  recoverable(item(db.load(), name), id)
  guard()
  const r = doctor(),
    g = await sdk(r.runtime)
  const result = db.change((s) => {
    const it = item(s, name)
    recoverable(it, id)
    stopped(it.manager)
    stopped(it.runner)
    assert(!it.session || !cmd(r.cli, 'list').includes(it.session), 'Session still live')
    const lock = '/private/tmp/sandbox-lab-machine-v1'
    let owner
    if (fs.existsSync(lock)) {
      owner = read(lock + '/owner')
      assert(
        owner.pid === it.manager && owner.token === it.owner && it.owner,
        'Unrelated machine lock',
      )
    }
    const candidates = [it.pending, it.working].filter((f) => f && fs.existsSync(db.dir + '/' + f))
    for (const f of candidates) unused(db.disk(f))
    if (it.disk) verified(db, it)
    if (candidates.length) {
      verify(r.config.image)
      const src = db.disk(candidates[0])
      const base = r.config.image + '/rootfs.ext4'
      const info = JSON.parse(cmd(r.config.qemu, 'info', '-f', 'qcow2', '--output=json', src))
      const ancestor = it.base && s.items.find((x) => x.id === it.base)
      const expected = it.disk ? verified(db, it) : ancestor ? verified(db, ancestor) : base
      assert([base, expected].includes(info['backing-filename']), 'Untrusted backing file')
      cmd(r.config.qemu, 'check', '-f', 'qcow2', src)
      const rel = 'environments/' + randomUUID() + '.qcow2',
        dest = db.dir + '/' + rel
      cmd(
        r.config.qemu,
        'convert',
        '-f',
        'qcow2',
        '-O',
        'qcow2',
        '-B',
        base,
        '-F',
        'raw',
        src,
        dest,
      )
      g.VmCheckpoint.writeTrailer(dest, {
        version: 1,
        name: it.name,
        createdAt: new Date().toISOString(),
        diskFile: rel.split('/')[1],
        guestAssetBuildId: imageID,
        snapshotKind: 'disk',
        createdWithVmm: 'krun',
        compatibleVmm: ['krun'],
      })
      assert.equal(g.VmCheckpoint.load(dest).guestAssetBuildId, imageID)
      cmd(r.config.qemu, 'compare', src, dest)
      it.history ??= []
      if (it.disk) it.history.push({ disk: it.disk, hash: it.hash })
      it.disk = rel
      it.hash = hash(dest)
      it.rescued = [
        ...(it.rescued || []),
        ...candidates.map((disk) => ({ disk, hash: hash(db.disk(disk)) })),
      ]
    }
    if (owner) {
      assert.deepEqual(read(lock + '/owner'), owner)
      fs.unlinkSync(lock + '/owner')
      fs.rmdirSync(lock)
    }
    return Object.assign(it, {
      state: 'stopped',
      reason: 'recovered',
      working: null,
      pending: null,
      session: null,
      runner: null,
      socket: null,
      updated: new Date(),
    })
  })
  db.log(result)
  return result
}
