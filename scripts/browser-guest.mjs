import { execFile, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync, statfsSync } from 'node:fs'
import {
  chown,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const workspace = '/workspace'
const recipe = 'alpine-3.23-aarch64-chromium-v1'
const browserUser = 'sandbox-browser'
const path = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
const packages = Object.freeze({
  chromium: '149.0.7827.53-r0',
  ffmpeg: '8.0.1-r1',
  'font-opensans': '0_git20210927-r1',
  'nss-tools': '3.123.1-r0',
})
const packagePins = Object.entries(packages).map(([name, version]) => name + '=' + version)
const publicUrl = 'https://example.org/'
const actionCount = 10
const artifactNames = ['start.png', 'finish.png', 'clip.mp4']
const artifactJournal = '.sandbox-lab-browser-artifacts.json'
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex')

const fixture = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<title>Sandbox Lab browser benchmark</title>
<style>
  * { box-sizing: border-box }
  body { background: #15233c; color: #f3f6fc; font: 18px "Open Sans", sans-serif; margin: 0; display: grid; place-items: center; min-height: 100vh }
  main { width: 520px; padding: 38px; border-radius: 20px; background: #233654; border: 1px solid #526882 }
  h1 { margin: 0 0 32px; font-size: 26px }
  label { display: block }
  output { font-size: 54px; font-weight: 700 }
  progress { display: block; width: 100%; height: 20px; margin: 16px 0 32px; accent-color: #4de0ad }
  button { padding: 14px 20px; border-radius: 8px; border: 0; color: #15233c; background: #4de0ad; font: inherit; font-weight: 700 }
  button:disabled { background: #a5b9ce }
</style>
<main>
  <h1>Sandbox Lab browser benchmark</h1>
  <label for="count">Actions completed</label>
  <output id="count" aria-live="polite">0</output> / ${actionCount}
  <progress id="progress" aria-label="Actions completed" value="0" max="${actionCount}"></progress>
  <button id="advance">Advance</button>
</main>
<script>
  const count = document.getElementById('count');
  const progress = document.getElementById('progress');
  const advance = document.getElementById('advance');
  advance.addEventListener('click', event => {
    if (!event.isTrusted || progress.value === progress.max) return;
    progress.value += 1;
    count.value = progress.value;
    if (progress.value === progress.max) advance.disabled = true;
  });
</script>
</html>`
const fixtureUrl = 'data:text/html;charset=utf-8,' + encodeURIComponent(fixture)

export function parseArgs([operation, target = 'local', ...extra]) {
  if (
    !['install', 'check', 'run'].includes(operation) ||
    !['local', 'public'].includes(target) ||
    extra.length
  ) {
    throw new Error('Usage: browser-guest.mjs install|check|run [local|public]')
  }
  return { operation, target }
}

async function command(file, args, signal, timeout = 15000) {
  return (
    await execute(file, args, { cwd: workspace, env: { PATH: path, LANG: 'C' }, signal, timeout })
  ).stdout.trim()
}

async function platform() {
  const message = 'This recipe requires the Alpine 3.23 aarch64 Gondolin guest and its root runner'
  if (process.platform !== 'linux' || process.arch !== 'arm64' || process.getuid() !== 0)
    throw new Error(message)
  const alpine = (await readFile('/etc/alpine-release', 'utf8')).trim()
  if (!/^3\.23\.\d+$/.test(alpine)) throw new Error(message)
  return { alpine, node: process.versions.node }
}

async function exactPackagesInstalled(signal) {
  try {
    await command('apk', ['info', '--exists', ...packagePins], signal)
    return true
  } catch (error) {
    if (Number.isInteger(error.code) && error.code > 0 && !signal.aborted) return false
    throw error
  }
}

async function browserIdentity(signal, create = false) {
  let accounts = await readFile('/etc/passwd', 'utf8')
  const find = () => accounts.split('\n').find((line) => line.startsWith(browserUser + ':'))
  if (!find() && create) {
    await command(
      'adduser',
      ['-D', '-H', '-h', '/nonexistent', '-s', '/sbin/nologin', browserUser],
      signal,
    )
    accounts = await readFile('/etc/passwd', 'utf8')
  }
  const [, , uidText, gidText] = find()?.split(':') ?? []
  const uid = Number(uidText),
    gid = Number(gidText)
  if (!Number.isSafeInteger(uid) || !Number.isSafeInteger(gid) || uid <= 0 || gid <= 0) {
    throw new Error('The dedicated unprivileged browser account is missing or invalid')
  }
  return { uid, gid }
}

async function versions(host, signal) {
  if (!(await exactPackagesInstalled(signal)))
    throw new Error('Pinned browser packages do not match the recipe')
  const chromium = await command('chromium', ['--version'], signal)
  const ffmpeg = (await command('ffmpeg', ['-version'], signal)).split('\n')[0]
  if (
    chromium.split(' ')[1] !== packages.chromium.split('-r')[0] ||
    ffmpeg.split(' ')[2] !== packages.ffmpeg.split('-r')[0]
  ) {
    throw new Error('Browser or video executable version does not match the recipe')
  }
  return { ...host, packages, chromium, ffmpeg }
}

export class CdpPipe {
  constructor(writer, reader, signal) {
    this.writer = writer
    this.signal = signal
    this.buffer = Buffer.alloc(0)
    this.pending = new Map()
    this.events = () => {}
    this.id = 0
    reader.on('data', (chunk) => this.receive(chunk))
    reader.on('end', () => this.fail(new Error('Chromium DevTools pipe closed')))
    reader.on('error', (error) => this.fail(error))
    writer.on('error', (error) => this.fail(error))
    this.abort = () => this.fail(signal.reason)
    signal.addEventListener('abort', this.abort, { once: true })
  }

  receive(chunk) {
    if (this.failure) return
    this.buffer = Buffer.concat([this.buffer, chunk])
    if (this.buffer.length > 8 * 1024 * 1024) {
      this.fail(new Error('Chromium DevTools response exceeded 8 MiB'))
      return
    }
    let end
    while ((end = this.buffer.indexOf(0)) >= 0) {
      const message = this.buffer.subarray(0, end).toString('utf8')
      this.buffer = this.buffer.subarray(end + 1)
      try {
        const reply = JSON.parse(message)
        const callback = this.pending.get(reply.id)
        if (callback) {
          this.pending.delete(reply.id)
          if (reply.error)
            callback.reject(new Error(callback.method + ' failed (' + reply.error.code + ')'))
          else callback.resolve(reply.result)
        } else if (reply.method) {
          this.events(reply)
        }
      } catch {
        this.fail(new Error('Invalid Chromium DevTools message'))
        return
      }
    }
  }

  fail(error) {
    if (this.failure) return
    this.failure = error
    this.signal.removeEventListener('abort', this.abort)
    for (const { reject } of this.pending.values()) reject(error)
    this.pending.clear()
  }

  send(method, params = {}, sessionId, timeout = 10000) {
    if (this.failure || this.signal.aborted)
      return Promise.reject(this.failure ?? this.signal.reason)
    const id = ++this.id
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(method + ' timed out'))
      }, timeout)
      this.pending.set(id, {
        method,
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
      this.writer.write(JSON.stringify({ id, method, params, sessionId }) + '\0')
    })
  }
}

function field(status, key) {
  return status
    .split('\n')
    .find((line) => line.startsWith(key + ':'))
    ?.split(':')[1]
    .trim()
}

export function verifyRenderer(browser, renderer, uid) {
  const userMatches = (status) =>
    field(status, 'Uid')?.split(/\s+/).length === 4 &&
    field(status, 'Uid')
      .split(/\s+/)
      .every((value) => Number(value) === uid)
  const parentFilters = Number(field(browser, 'Seccomp_filters'))
  const rendererFilters = Number(field(renderer, 'Seccomp_filters'))
  const pidNamespaces =
    field(renderer, 'NSpid')?.split(/\s+/).length > field(browser, 'NSpid')?.split(/\s+/).length
  if (
    uid <= 0 ||
    !userMatches(browser) ||
    !userMatches(renderer) ||
    !pidNamespaces ||
    field(renderer, 'NoNewPrivs') !== '1' ||
    field(renderer, 'Seccomp') !== '2' ||
    !Number.isSafeInteger(parentFilters) ||
    !Number.isSafeInteger(rendererFilters) ||
    rendererFilters <= parentFilters
  ) {
    throw new Error(
      'Linux /proc did not confirm an unprivileged, namespaced, seccomp-filtered renderer',
    )
  }
  return { uid, rendererSeccomp: 2, rendererAdditionalFilters: rendererFilters - parentFilters }
}

export function verifySandboxStatus(status) {
  const values = new Map(status.rows ?? [])
  const namespaceSandbox = values.get('Layer 1 Sandbox') === 'Namespace'
  const suidSandbox = values.get('Layer 1 Sandbox') === 'SUID'
  const required = [
    'PID namespaces',
    'Network namespaces',
    'Seccomp-BPF sandbox',
    'Seccomp-BPF sandbox supports TSYNC',
  ]
  if (
    status.url !== 'chrome://sandbox/' ||
    status.evaluation !== 'You are adequately sandboxed.' ||
    !(namespaceSandbox || suidSandbox) ||
    !required.every((key) => values.get(key) === 'Yes')
  ) {
    throw new Error('chrome://sandbox did not confirm namespace and seccomp isolation')
  }
  return {
    namespaceSandbox,
    suidSandbox,
    pidNamespaces: true,
    networkNamespaces: true,
    seccompBpf: true,
    seccompTsync: true,
  }
}

async function terminate(child, exit, cdp) {
  try {
    await cdp.send('Browser.close', {}, undefined, 1000)
  } catch {
    // Chromium can close the pipe before replying.
  }
  for (const signal of [null, 'SIGTERM', 'SIGKILL']) {
    if (child.pid && signal) {
      try {
        process.kill(-child.pid, signal)
      } catch (error) {
        if (error.code !== 'ESRCH') throw error
      }
    }
    if (await Promise.race([exit.then(() => true), delay(500, false, { ref: false })])) return
  }
  throw new Error('Chromium did not terminate')
}

async function publicTrust(profile, options, signal) {
  // Chromium M146+ uses the per-user NSS DB on Linux. This HOME is removed after the run.
  const db = join(profile, '.local', 'share', 'pki', 'nssdb')
  const certificate = join(profile, 'gondolin-ca.crt')
  const passwordFile = join(profile, 'nss-password')
  await mkdir(db, { recursive: true })
  for (const dir of ['.local', '.local/share', '.local/share/pki', '.local/share/pki/nssdb']) {
    await chown(join(profile, dir), options.uid, options.gid)
  }
  // The Gondolin-managed public CA mount is available to the guest runner only.
  await copyFile('/etc/gondolin/mitm/ca.crt', certificate)
  await writeFile(passwordFile, randomBytes(16).toString('hex') + '\n', { mode: 0o600 })
  await chown(passwordFile, options.uid, options.gid)
  const certutil = (args) => {
    const pending = execute('certutil', ['-d', 'sql:' + db, '-f', passwordFile, ...args], {
      ...options,
      signal,
      timeout: 5000,
      maxBuffer: 8192,
    })
    pending.child.stdin.end()
    return pending
  }
  try {
    await certutil(['-N'])
    await certutil(['-A', '-t', 'C,,', '-n', 'Gondolin VM HTTPS', '-i', certificate])
  } finally {
    await rm(passwordFile, { force: true })
  }
}

async function withBrowser(identity, target, signal, run) {
  const profile = await mkdtemp(join(workspace, '.browser-profile-'))
  try {
    await chown(profile, identity.uid, identity.gid)
    const resolver =
      target === 'public' ? 'MAP * ~NOTFOUND, EXCLUDE example.org' : 'MAP * ~NOTFOUND'
    const options = {
      ...identity,
      cwd: profile,
      env: {
        PATH: path,
        LANG: 'C',
        HOME: profile,
        XDG_CACHE_HOME: join(profile, 'cache'),
        XDG_CONFIG_HOME: join(profile, 'config'),
      },
    }
    if (target === 'public') await publicTrust(profile, options, signal)
    const child = spawn(
      'chromium',
      [
        '--headless',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-extensions',
        '--disable-default-apps',
        '--disable-sync',
        '--disable-quic',
        '--no-first-run',
        '--no-default-browser-check',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--no-proxy-server',
        '--host-resolver-rules=' + resolver,
        '--remote-debugging-pipe',
        '--user-data-dir=' + profile,
        'about:blank',
      ],
      {
        ...options,
        detached: true,
        stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
      },
    )
    const cdp = new CdpPipe(child.stdio[3], child.stdio[4], signal)
    let startupError
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      startupError ??= chunk
        .split('\n')
        .find((line) => /FATAL|No usable sandbox|Failed to move to new namespace/.test(line))
    })
    const exit = new Promise((resolve) => {
      child.once('exit', resolve)
      child.once('error', (error) => {
        cdp.fail(error)
        resolve()
      })
    })
    let connected = false
    try {
      const { product } = await cdp.send('Browser.getVersion')
      connected = true
      if (product.split('/')[1] !== packages.chromium.split('-r')[0]) {
        throw new Error('Running Chromium version does not match the recipe')
      }
      const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
      const send = (method, params, timeout) => cdp.send(method, params, sessionId, timeout)
      const evaluate = async (expression) => {
        const { result, exceptionDetails } = await send('Runtime.evaluate', {
          expression,
          returnByValue: true,
        })
        if (exceptionDetails) throw new Error('Page verification failed')
        return result.value
      }
      const navigate = async (url) => {
        const { errorText } = await send('Page.navigate', { url }, 20000)
        if (errorText) throw new Error('Chromium navigation failed: ' + errorText)
      }
      await navigate('chrome://sandbox/')
      const status = await until(
        () =>
          evaluate(`({
        url: location.href,
        rows: Array.from(document.querySelectorAll("tr"), row => Array.from(row.cells, cell => cell.innerText.trim())),
        evaluation: document.getElementById("evaluation")?.innerText.trim()
      })`),
        (value) => value?.url === 'chrome://sandbox/' && value.evaluation,
        signal,
      )
      const browserStatus = await readFile('/proc/' + child.pid + '/status', 'utf8')
      const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
      const renderers = processInfo.filter((entry) => entry.type === 'renderer')
      if (!renderers.length) throw new Error('Chromium renderer process was not reported')
      const kernel = await Promise.all(
        renderers.map(async (entry) => {
          const procStatus = await readFile('/proc/' + entry.id + '/status', 'utf8')
          return verifyRenderer(browserStatus, procStatus, identity.uid)
        }),
      )
      const isolation = {
        ...verifySandboxStatus(status),
        ...kernel[0],
        renderersChecked: kernel.length,
      }
      return await run({ cdp, send, evaluate, navigate, sessionId, isolation })
    } catch (error) {
      if (startupError && !connected) throw new Error(startupError.slice(0, 240))
      throw error
    } finally {
      await terminate(child, exit, cdp)
    }
  } finally {
    await rm(profile, { recursive: true, force: true })
  }
}

async function until(check, done, signal) {
  const deadline = performance.now() + 8000
  do {
    const result = await check()
    if (done(result)) return result
    await delay(25, undefined, { signal })
  } while (performance.now() < deadline)
  throw new Error('Expected browser page state did not become ready')
}

async function capture(send, file) {
  const { data } = await send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: false,
  })
  const bytes = Buffer.from(data, 'base64')
  if (
    !bytes.subarray(0, 8).equals(pngSignature) ||
    bytes.readUInt32BE(16) !== 640 ||
    bytes.readUInt32BE(20) !== 480
  ) {
    throw new Error('Invalid Chromium screenshot')
  }
  await writeFile(file, bytes, { flag: 'wx' })
}

function frameFile(staging, action) {
  return join(staging, 'frame-' + String(action).padStart(2, '0') + '.png')
}

async function localRun({ send, navigate, evaluate }, staging, elapsed, signal) {
  await send('Emulation.setDeviceMetricsOverride', {
    width: 640,
    height: 480,
    deviceScaleFactor: 1,
    mobile: false,
  })
  await navigate(fixtureUrl)
  const point = await until(
    () =>
      evaluate(`(() => {
    const button = document.getElementById("advance");
    if (!button || document.title !== "Sandbox Lab browser benchmark" || document.fonts.status !== "loaded") return;
    const { x, y, width, height } = button.getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  })()`),
    Boolean,
    signal,
  )
  await capture(send, frameFile(staging, 0))
  let firstActionMs
  for (let action = 1; action <= actionCount; action += 1) {
    const click = { ...point, button: 'left', clickCount: 1 }
    await send('Input.dispatchMouseEvent', { ...click, type: 'mousePressed' })
    await send('Input.dispatchMouseEvent', { ...click, type: 'mouseReleased' })
    const state = await evaluate(`({
      count: Number(document.getElementById("count").value),
      progress: document.getElementById("progress").value,
      done: document.getElementById("advance").disabled
    })`)
    if (
      state.count !== action ||
      state.progress !== action ||
      state.done !== (action === actionCount)
    ) {
      throw new Error('Browser action ' + action + ' did not advance the fixture exactly once')
    }
    firstActionMs ??= elapsed()
    await capture(send, frameFile(staging, action))
  }
  return { firstActionMs, actions: actionCount }
}

async function publicRun({ cdp, send, navigate, evaluate, sessionId }, elapsed, signal) {
  let denied = false
  let status
  cdp.events = (event) => {
    if (event.sessionId !== sessionId) return
    if (
      event.method === 'Network.responseReceived' &&
      event.params.type === 'Document' &&
      event.params.response.url === publicUrl
    )
      status = event.params.response.status
    if (event.method !== 'Fetch.requestPaused') return
    const { requestId, request } = event.params
    if (request.url !== publicUrl || request.method !== 'GET') {
      denied = true
      void send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch((error) =>
        cdp.fail(error),
      )
      return
    }
    void send('Fetch.continueRequest', { requestId }).catch((error) => cdp.fail(error))
  }
  await send('Network.enable')
  await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] })
  await navigate(publicUrl)
  await until(
    () =>
      evaluate(
        `location.href === ${JSON.stringify(publicUrl)} && document.title === "Example Domain"`,
      ),
    (ready) => ready && status >= 200 && status < 300,
    signal,
  )
  return {
    pageReadyMs: elapsed(),
    firstActionMs: null,
    actions: 0,
    status,
    blockedRequests: denied,
  }
}

async function encode(staging, signal) {
  const output = join(staging, 'clip.mp4')
  await command(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-threads',
      '1',
      '-framerate',
      '4',
      '-i',
      join(staging, 'frame-%02d.png'),
      '-c:v',
      'libx264',
      '-threads',
      '1',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      output,
    ],
    signal,
    30000,
  )
  const {
    streams: [video],
  } = JSON.parse(
    await command(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=codec_name,width,height,nb_frames',
        '-of',
        'json',
        output,
      ],
      signal,
    ),
  )
  if (
    video?.codec_name !== 'h264' ||
    video.width !== 640 ||
    video.height !== 480 ||
    Number(video.nb_frames) !== actionCount + 1
  ) {
    throw new Error('Encoded clip does not contain all benchmark frames')
  }
  await rename(frameFile(staging, 0), join(staging, 'start.png'))
  await rename(frameFile(staging, actionCount), join(staging, 'finish.png'))
  await publishArtifacts(staging)
}

async function boundedFile(path, maxBytes) {
  const info = await lstat(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!info) return null
  if (!info.isFile() || info.size > maxBytes) throw new Error('Unexpected file at ' + path)
  return await readFile(path)
}

async function artifactHash(path) {
  const bytes = await boundedFile(path, 8 * 1024 * 1024)
  return bytes && createHash('sha256').update(bytes).digest('hex')
}

async function verifyArtifactOwnership() {
  const journal = await boundedFile(join(workspace, artifactJournal), 4096)
  const owned = journal ? JSON.parse(journal) : {}
  const existing = {}
  for (const name of artifactNames) {
    const hash = await artifactHash(join(workspace, name))
    if (hash && (!Array.isArray(owned[name]) || !owned[name].includes(hash))) {
      throw new Error('Refusing to replace an unrelated file at ' + join(workspace, name))
    }
    existing[name] = hash
  }
  return existing
}

async function publishArtifacts(staging) {
  const previous = await verifyArtifactOwnership()
  const next = {}
  const known = {}
  for (const name of artifactNames) {
    next[name] = [await artifactHash(join(staging, name))]
    known[name] = previous[name] ? [previous[name], ...next[name]] : next[name]
  }
  const saveJournal = async (contents) => {
    await writeFile(join(staging, artifactJournal), JSON.stringify(contents), { flag: 'wx' })
    await rename(join(staging, artifactJournal), join(workspace, artifactJournal))
  }
  // Record both generations first so an interrupted publication is safe to retry.
  await saveJournal(known)
  for (const name of artifactNames) await rename(join(staging, name), join(workspace, name))
  await saveJournal(next)
}

function trackGuestResources() {
  const intervalMs = 50
  let samples = 0
  let minMemoryAvailableBytes = Infinity
  let minDiskAvailableBytes = Infinity
  let initialCpu
  let lastCpu
  const sample = () => {
    try {
      const memory = /^MemAvailable:\s+(\d+) kB$/m.exec(readFileSync('/proc/meminfo', 'utf8'))
      const disk = statfsSync(workspace)
      const ticks = readFileSync('/proc/stat', 'utf8')
        .split('\n', 1)[0]
        .trim()
        .split(/\s+/)
        .slice(1, 9)
        .map(Number)
      if (!memory || ticks.length !== 8 || !ticks.every(Number.isFinite)) return
      const [user, nice, system, idle, iowait, irq, softirq, steal] = ticks
      const busy = user + nice + system + irq + softirq + steal
      lastCpu = { busy, total: busy + idle + iowait }
      initialCpu ??= lastCpu
      minMemoryAvailableBytes = Math.min(minMemoryAvailableBytes, Number(memory[1]) * 1024)
      minDiskAvailableBytes = Math.min(minDiskAvailableBytes, disk.bavail * disk.bsize)
      samples++
    } catch {
      // Platform reporting failures leave this sample absent.
    }
  }
  sample()
  const timer = setInterval(sample, intervalMs).unref()
  return () => {
    clearInterval(timer)
    sample()
    const cpuTotalTicks = lastCpu ? lastCpu.total - initialCpu.total : null
    return {
      samples,
      intervalMs,
      minMemoryAvailableBytes: samples ? minMemoryAvailableBytes : null,
      minDiskAvailableBytes: samples ? minDiskAvailableBytes : null,
      cpuBusyTicks: cpuTotalTicks ? lastCpu.busy - initialCpu.busy : null,
      cpuTotalTicks: cpuTotalTicks || null,
    }
  }
}

async function main(args, signal) {
  const started = performance.now()
  const elapsed = () => Math.round(performance.now() - started)
  const { operation, target } = parseArgs(args)
  const host = await platform()
  const result = { ok: true, recipe, operation, target }
  if (operation === 'install') {
    const installed = await exactPackagesInstalled(signal)
    if (!installed)
      await command('apk', ['add', '--no-cache', '--quiet', ...packagePins], signal, 540000)
    await browserIdentity(signal, true)
    return {
      ...result,
      versions: await versions(host, signal),
      packagesAlreadyInstalled: installed,
      elapsedMs: elapsed(),
    }
  }
  result.versions = await versions(host, signal)
  const identity = await browserIdentity(signal)
  const artifacts = operation === 'run' && target === 'local'
  if (artifacts) await verifyArtifactOwnership()
  const staging = artifacts ? await mkdtemp(join(workspace, '.browser-artifacts-')) : null
  try {
    await withBrowser(identity, operation === 'run' ? target : 'local', signal, async (browser) => {
      result.isolation = browser.isolation
      result.browserReadyMs = elapsed()
      if (operation === 'run') {
        const measured = staging
          ? await localRun(browser, staging, elapsed, signal)
          : await publicRun(browser, elapsed, signal)
        Object.assign(result, measured)
      }
    })
    if (staging) {
      await encode(staging, signal)
      result.artifacts = artifactNames
    }
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true })
  }
  return { ...result, elapsedMs: elapsed() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = new AbortController()
  for (const name of ['SIGINT', 'SIGTERM']) {
    process.once(name, () => controller.abort(new Error('Browser guest interrupted by ' + name)))
  }
  const stopSampling = trackGuestResources()
  try {
    const result = await main(process.argv.slice(2), controller.signal)
    controller.signal.throwIfAborted()
    console.log(JSON.stringify({ ...result, guestResources: stopSampling() }))
  } catch (error) {
    stopSampling()
    console.error(
      'browser-guest: ' +
        String(error.message ?? error)
          .replace(/\s+/g, ' ')
          .slice(0, 400),
    )
    process.exitCode = 1
  }
}
