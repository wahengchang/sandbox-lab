import { VM, VmCheckpoint, createHttpHooks } from '@earendil-works/gondolin'
import { execFileSync as x, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtempSync, readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
const { LAB_TEST_DIR: E, GONDOLIN_GUEST_DIR: imagePath, GONDOLIN_CLI: cliPath } = process.env
assert(
  E && imagePath && cliPath && process.env.LAB_GUARD,
  'Supply a disposable absolute test directory, image, CLI and executable LAB_GUARD',
)
const id = JSON.parse(readFileSync(imagePath + '/manifest.json')).buildId
const dir = mkdtempSync(E + '/a00-')
const cmd = (f, ...args) => x(f, args, { encoding: 'utf8' }).trim()
const hash = (f) => cmd('shasum', '-a256', f).split(' ')[0]
let sid, baseHash
for (const n of [0, 1, 2]) {
  cmd(process.env.LAB_GUARD)
  const disk = dir + '/' + n + '.qcow2',
    cp = dir + '/cp' + n + '.qcow2',
    base = n ? dir + '/cp0.qcow2' : imagePath + '/rootfs.ext4'
  if (n) assert.equal(hash(base), baseHash)
  cmd('qemu-img', 'create', '-f', 'qcow2', '-F', n ? 'qcow2' : 'raw', '-b', base, disk, '2G')
  const { httpHooks } = createHttpHooks({ blockInternalRanges: true })
  console.log(new Date(), disk)
  let vm
  try {
    vm = await VM.create({
      memory: '1G',
      cpus: 2,
      vfs: { mounts: {} },
      httpHooks,
      sessionLabel: 'a00',
      sandbox: {
        vmm: 'krun',
        imagePath,
        netEnabled: true,
        mitmCertDir: E + '/ca',
        rootDiskPath: disk,
        rootDiskFormat: 'qcow2',
        rootDiskReadOnly: false,
        rootDiskDeleteOnClose: false,
      },
    })
    console.log((await vm.exec(['uname', '-m'])).stdout)
    async function cli(s) {
      const r = await promisify(execFile)(
        cliPath,
        ['exec', '--sock', vm.id, '--', 'sh', '-ec', s],
        { timeout: 65000 },
      )
      console.log(vm.id, s, r.stdout.trim(), r.stderr)
      return r.stdout.trim()
    }
    assert.notEqual(sid, vm.id)
    sid = vm.id
    if (!n) await cli('echo first >/opt/marker; uname -m; resize2fs /dev/vda; df -h /')
    assert.equal(await cli('cat /opt/marker'), 'first')
    let pid = cmd('/usr/sbin/lsof', '-t', disk)
      .split('\n')
      .find((p) => cmd('ps', '-p', p, '-o', 'comm=').endsWith('gondolin-krun-runner'))
    assert(pid)
    console.log(
      pid,
      cmd('/usr/sbin/lsof', '-nP', '-p', pid)
        .split('\n')
        .filter((s) => /qcow2|rootfs/.test(s)),
    )
    if (n === 1) await cli('echo branch >/opt/marker')
    await cli(
      'curl -fsS --max-time 15 https://example.com -o /dev/null; ! curl -fsS --max-time 4 http://10.0.2.2:49786/',
    )
    if (!n) {
      await cli(
        'mkdir -p /tmp/web; echo preview >/tmp/web/index.html; python3 -m http.server 8787 --directory /tmp/web </dev/null >/tmp/web.log 2>&1 &',
      )
      vm.setIngressRoutes([{ port: 8787, prefix: '/', stripPrefix: true }])
      const access = await vm.enableIngress({ listenHost: '127.0.0.1' })
      await delay(600)
      console.log(access.url)
      assert.equal((await (await fetch(access.url)).text()).trim(), 'preview')
      await access.close()
      await cli('sleep 31; echo alive')
    }
    await vm.checkpoint(cp)
    assert.equal(VmCheckpoint.load(cp).guestAssetBuildId, id)
    assert(!cmd('ps', '-axo', 'pid=,comm=').includes(pid + ' /'))
    assert(!cmd(cliPath, 'list').includes(sid))
    console.log('stopped', pid, hash(cp), new Date())
    if (!n) baseHash = hash(cp)
    if (n === 1) console.log('simulated failure after checkpoint, skipping publication')
  } finally {
    await vm?.close()
  }
}
