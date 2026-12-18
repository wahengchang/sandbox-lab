import os from 'node:os'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { cmd, guard, sdk, verify, imageID } from './common.mjs'
export function budget(...paths) {
  assert(
    os.cpus().length >= 2 &&
      os.totalmem() >= 2 * 2 ** 30 &&
      +cmd('sysctl', '-n', 'kern.memorystatus_vm_pressure_level') < 4,
    'CPU or memory pressure',
  )
  for (const p of [...paths, '/System/Volumes/Data']) {
    const s = fs.statfsSync(p)
    assert(s.bavail * s.bsize >= 12 * 2 ** 30, 'Need 2 GiB for disk plus 10 GiB free on ' + p)
  }
}
export function network(g) {
  return g.createHttpHooks({
    blockInternalRanges: true,
    isIpAllowed: ({ ip }) =>
      !ip.includes(':') &&
      !Object.values(os.networkInterfaces())
        .flat()
        .some((x) => x.address === ip),
  }).httpHooks
}
export function stopped(pid) {
  if (pid)
    assert(
      !cmd('ps', '-axo', 'pid=').split(/\s+/).includes(String(pid)),
      'Check runner before releasing lock',
    )
}
export async function boot(r, disk, base) {
  const g = await sdk(r.runtime),
    { image, cache } = r.config
  guard()
  budget(cache, os.homedir(), disk.slice(0, disk.lastIndexOf('/')))
  verify(image)
  assert(!fs.existsSync(disk))
  if (base) assert.equal(g.VmCheckpoint.load(base).guestAssetBuildId, imageID)
  cmd(
    r.config.qemu,
    'create',
    '-f',
    'qcow2',
    '-F',
    base ? 'qcow2' : 'raw',
    '-b',
    base || image + '/rootfs.ext4',
    disk,
    '2G',
  )
  const vm = await g.VM.create({
    memory: '1G',
    cpus: 2,
    vfs: { mounts: {} },
    allowWebSockets: false,
    httpHooks: network(g),
    sessionLabel: 'sandbox-lab',
    sandbox: {
      vmm: 'krun',
      imagePath: image,
      netEnabled: true,
      mitmCertDir: cache + '/sandbox-lab-ca',
      rootDiskPath: disk,
      rootDiskFormat: 'qcow2',
      rootDiskReadOnly: false,
      rootDiskDeleteOnClose: false,
    },
  })
  try {
    const result = await vm.exec(['sh', '-ec', 'resize2fs /dev/vda; mkdir -p /workspace; uname -m'])
    assert(result.exitCode === 0 && result.stdout.includes('aarch64'), result.stderr)
    assert(cmd('/usr/sbin/lsof', '-t', disk).split('\n').includes(String(vm.getHostPid())))
    return vm
  } catch (e) {
    await vm.close()
    throw e
  }
}
export async function save(r, vm, target) {
  guard()
  const pid = vm.getHostPid()
  assert(!fs.existsSync(target))
  assert.equal((await vm.exec(['sync'])).exitCode, 0)
  await vm.checkpoint(target)
  stopped(pid)
  const g = await sdk(r.runtime)
  assert.equal(g.VmCheckpoint.load(target).guestAssetBuildId, imageID)
  const info = JSON.parse(cmd(r.config.qemu, 'info', '--output=json', target))
  assert.equal(
    info['full-backing-filename'] || info['backing-filename'],
    r.config.image + '/rootfs.ext4',
  )
}
