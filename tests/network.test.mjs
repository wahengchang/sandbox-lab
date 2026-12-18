import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import { doctor, sdk } from '../scripts/common.mjs'
import { network } from '../scripts/engine.mjs'
test(
  'SDK policy rejects private resolutions and all local interfaces',
  { skip: !process.env.LAB_NETWORK_TEST },
  async () => {
    const hooks = network(await sdk(doctor().runtime))
    const allowed = (ip) =>
      hooks.isIpAllowed({
        ip,
        hostname: 'controlled.invalid',
        port: 443,
        protocol: 'https:',
        family: ip.includes(':') ? 6 : 4,
      })
    for (const ip of [
      '10.0.0.8',
      '192.168.0.100',
      '172.16.1.5',
      '169.254.169.254',
      '::ffff:127.0.0.1',
      'fd00::5',
      'fe80::1',
      ...Object.values(os.networkInterfaces())
        .flat()
        .map((x) => x.address),
    ]) {
      assert.equal(await allowed(ip), false, ip)
    }
    assert.equal(await allowed('1.1.1.1'), true)
  },
)
