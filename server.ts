import { type ChildProcess, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// ============================================================================
// Pure TCP Helper Subprocess (--helper)
// Runs without acde-listen.js so aria2c can bind/connect over real 127.0.0.1 TCP
// ============================================================================
if (process.argv.includes('--helper')) {
  const getFreePort = (): Promise<number> =>
    new Promise((resolve, reject) => {
      const srv = net.createServer()
      srv.unref()
      srv.on('error', reject)
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address()
        const port = typeof addr === 'object' && addr ? addr.port : 0
        srv.close(() => resolve(port))
      })
    })

  const SAMPLE_SIZE = 12 * 1024 * 1024 // 12 MB deterministic offline test file
  const CHUNK_SIZE = 256 * 1024 // 256 KB
  const CHUNK_DELAY_MS = 70 // ~3.5 MB/s so progress & pause/resume are clearly visible

  const chunkBuf = Buffer.alloc(CHUNK_SIZE)
  for (let i = 0; i < CHUNK_SIZE; i++) {
    chunkBuf[i] = (i * 31 + 17) & 0xff
  }

  const sampleServer = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
    if (reqUrl.pathname !== '/motrix-sample-test.bin') {
      res.writeHead(404, { 'Content-Type': 'text/plain' })
      res.end('Not found')
      return
    }

    let start = 0
    let end = SAMPLE_SIZE - 1
    let status = 200
    const headers: Record<string, string | number> = {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="motrix-sample-test.bin"',
      'Accept-Ranges': 'bytes',
    }

    const rangeHeader = req.headers.range
    if (rangeHeader) {
      const m = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader)
      if (m) {
        start = Number.parseInt(m[1], 10)
        end = m[2] ? Math.min(SAMPLE_SIZE - 1, Number.parseInt(m[2], 10)) : SAMPLE_SIZE - 1
        if (start > end || start >= SAMPLE_SIZE) {
          res.writeHead(416, { 'Content-Range': `bytes */${SAMPLE_SIZE}` })
          res.end()
          return
        }
        status = 206
        headers['Content-Range'] = `bytes ${start}-${end}/${SAMPLE_SIZE}`
      }
    }

    headers['Content-Length'] = end - start + 1
    res.writeHead(status, headers)

    if (req.method === 'HEAD') {
      res.end()
      return
    }

    let pos = start
    let closed = false
    req.on('close', () => {
      closed = true
    })

    const pump = () => {
      if (closed || res.destroyed) return
      if (pos > end) {
        res.end()
        return
      }
      const len = Math.min(CHUNK_SIZE, end - pos + 1)
      const slice = len === CHUNK_SIZE ? chunkBuf : chunkBuf.subarray(0, len)
      pos += len
      res.write(slice, () => {
        if (!closed && !res.destroyed) {
          setTimeout(pump, CHUNK_DELAY_MS)
        }
      })
    }
    pump()
  })

  ;(async () => {
    const rpcPort = await getFreePort()
    await new Promise<void>((resolve) => sampleServer.listen(0, '127.0.0.1', resolve))
    const addr = sampleServer.address()
    const samplePort = typeof addr === 'object' && addr ? addr.port : 0
    process.stdout.write(`${JSON.stringify({ rpcPort, samplePort })}\n`)
  })()

  process.stdin.resume()
  process.stdin.on('end', () => {
    sampleServer.close()
    process.exit(0)
  })
} else {
  // Normal acde backend mode
}

// ============================================================================
// Main Backend Logic
// ============================================================================

interface MotrixConfig {
  downloadDir: string
  maxConcurrentDownloads: number
  split: number
  maxDownloadLimit: string
}

function resolveAria2Binary(): string {
  const exeName = process.platform === 'win32' ? 'aria2c.exe' : 'aria2c'
  const candidates = [
    path.join(__dirname, 'bin', exeName),
    ...(process.platform === 'win32'
      ? [path.join(os.homedir(), '.acdev', 'current', 'bin', 'aria2c.exe')]
      : []),
  ]
  for (const p of candidates) {
    if (fs.existsSync(p)) return p
  }
  return exeName
}

function resolveDataDir(): string {
  const candidates = [
    process.env.ACDE_DATA_DIR,
    process.env.XDG_DATA_HOME ? path.join(process.env.XDG_DATA_HOME, 'motrix-acde') : undefined,
    path.join(os.homedir(), '.local', 'share', 'motrix-acde'),
    path.join(os.tmpdir(), 'motrix-acde'),
  ].filter((p): p is string => Boolean(p))

  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true })
      return dir
    } catch {
      // try next
    }
  }
  return process.cwd()
}

function resolveDefaultDownloadDir(dataDir: string): string {
  const homeDownloads = path.join(os.homedir(), 'Downloads')
  if (fs.existsSync(homeDownloads)) return homeDownloads
  const fallback = path.join(dataDir, 'downloads')
  fs.mkdirSync(fallback, { recursive: true })
  return fallback
}

const DATA_DIR = resolveDataDir()
const CONFIG_FILE = path.join(DATA_DIR, 'config.json')
const SESSION_FILE = path.join(DATA_DIR, 'aria2.session')
const ARIA2_BIN = resolveAria2Binary()
const ARIA2_CONF = path.join(__dirname, 'extra', 'aria2.conf')

function defaultConfig(): MotrixConfig {
  return {
    downloadDir: resolveDefaultDownloadDir(DATA_DIR),
    maxConcurrentDownloads: 3,
    split: 8,
    maxDownloadLimit: '0',
  }
}

async function readConfig(): Promise<MotrixConfig> {
  const base = defaultConfig()
  try {
    const raw = await fsp.readFile(CONFIG_FILE, 'utf8')
    const parsed = JSON.parse(raw) as Partial<MotrixConfig>
    return {
      downloadDir:
        typeof parsed.downloadDir === 'string' && parsed.downloadDir.trim()
          ? parsed.downloadDir.trim()
          : base.downloadDir,
      maxConcurrentDownloads:
        typeof parsed.maxConcurrentDownloads === 'number' &&
        parsed.maxConcurrentDownloads >= 1 &&
        parsed.maxConcurrentDownloads <= 16
          ? Math.floor(parsed.maxConcurrentDownloads)
          : base.maxConcurrentDownloads,
      split:
        typeof parsed.split === 'number' && parsed.split >= 1 && parsed.split <= 64
          ? Math.floor(parsed.split)
          : base.split,
      maxDownloadLimit:
        typeof parsed.maxDownloadLimit === 'string' ? parsed.maxDownloadLimit : base.maxDownloadLimit,
    }
  } catch {
    return base
  }
}

async function writeConfig(cfg: MotrixConfig): Promise<void> {
  await fsp.mkdir(DATA_DIR, { recursive: true })
  const tmp = `${CONFIG_FILE}.tmp`
  await fsp.writeFile(tmp, JSON.stringify(cfg, null, 2), 'utf8')
  await fsp.rename(tmp, CONFIG_FILE)
}

interface EngineState {
  rpcPort: number
  samplePort: number
  secret: string
  helperProc: ChildProcess
  aria2Proc: ChildProcess
  aria2Version: string
}

let enginePromise: Promise<EngineState> | null = null
let activeEngine: EngineState | null = null

function cleanupChildren() {
  if (activeEngine) {
    try {
      if (!activeEngine.aria2Proc.killed) activeEngine.aria2Proc.kill()
    } catch {}
    try {
      if (!activeEngine.helperProc.killed) activeEngine.helperProc.kill()
    } catch {}
    activeEngine = null
  }
}

if (!process.argv.includes('--helper')) {
  process.once('exit', cleanupChildren)
  process.once('SIGINT', () => {
    cleanupChildren()
    process.exit(0)
  })
  process.once('SIGTERM', () => {
    cleanupChildren()
    process.exit(0)
  })
}

async function rawRpcCall(
  port: number,
  secret: string,
  method: string,
  params: unknown[] = []
): Promise<unknown> {
  const finalParams = method === 'system.multicall' ? params : [`token:${secret}`, ...params]
  const payload = {
    jsonrpc: '2.0',
    id: crypto.randomUUID(),
    method,
    params: finalParams,
  }
  const res = await fetch(`http://127.0.0.1:${port}/jsonrpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const data = (await res.json()) as { result?: unknown; error?: { code: number; message: string } }
  if (data.error) {
    throw new Error(`aria2 RPC error (${data.error.code}): ${data.error.message}`)
  }
  return data.result
}

async function ensureEngine(): Promise<EngineState> {
  if (activeEngine) return activeEngine
  if (enginePromise) return enginePromise

  enginePromise = (async () => {
    const cfg = await readConfig()
    await fsp.mkdir(cfg.downloadDir, { recursive: true })
    if (!fs.existsSync(SESSION_FILE)) {
      await fsp.writeFile(SESSION_FILE, '', 'utf8')
    }

    // Spawn --helper without acde-listen preload
    const cleanEnv = { ...process.env }
    delete cleanEnv.NODE_OPTIONS
    delete cleanEnv.BUN_OPTIONS
    const helperProc = spawn(process.execPath, [__filename, '--helper'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: cleanEnv,
      windowsHide: true,
    })

    const ports = await new Promise<{ rpcPort: number; samplePort: number }>((resolve, reject) => {
      const rl = readline.createInterface({ input: helperProc.stdout })
      const timer = setTimeout(() => reject(new Error('启动内部 TCP 服务超时')), 5000)
      rl.on('line', (line) => {
        // Bun auto-serves the module's default export and prints
        // "Started server: ..." before the helper's JSON line: skip it.
        if (!line.trim().startsWith('{')) return
        rl.removeAllListeners('line')
        clearTimeout(timer)
        try {
          resolve(JSON.parse(line))
        } catch (err) {
          reject(err)
        }
      })
      helperProc.once('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
    })

    const secret = crypto.randomBytes(16).toString('hex')
    const args: string[] = [
      `--enable-rpc=true`,
      `--rpc-listen-all=false`,
      `--rpc-listen-port=${ports.rpcPort}`,
      `--rpc-secret=${secret}`,
      `--dir=${cfg.downloadDir}`,
      `--max-concurrent-downloads=${cfg.maxConcurrentDownloads}`,
      `--split=${cfg.split}`,
      `--max-overall-download-limit=${cfg.maxDownloadLimit}`,
      `--input-file=${SESSION_FILE}`,
      `--save-session=${SESSION_FILE}`,
      `--save-session-interval=5`,
      `--continue=true`,
      `--quiet=true`,
    ]
    if (fs.existsSync(ARIA2_CONF)) {
      args.unshift(`--conf-path=${ARIA2_CONF}`)
    }

    const aria2Proc = spawn(ARIA2_BIN, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })

    let aria2Stderr = ''
    let spawnError: Error | null = null
    aria2Proc.once('error', (err) => {
      spawnError = err
    })
    aria2Proc.stderr.on('data', (chunk: Buffer) => {
      aria2Stderr += chunk.toString('utf8')
    })

    aria2Proc.once('exit', () => {
      activeEngine = null
      enginePromise = null
    })

    // Wait for aria2 JSON-RPC to become ready
    let aria2Version = 'aria2'
    const deadline = Date.now() + 6000
    while (Date.now() < deadline) {
      if (spawnError) {
        throw new Error(`无法启动 aria2c (${ARIA2_BIN}): ${spawnError.message}`)
      }
      try {
        const ver = (await rawRpcCall(ports.rpcPort, secret, 'aria2.getVersion')) as {
          version?: string
        }
        aria2Version = ver?.version ? `aria2 ${ver.version}` : 'aria2'
        break
      } catch {
        if (spawnError) {
          throw new Error(`无法启动 aria2c (${ARIA2_BIN}): ${spawnError.message}`)
        }
        if (aria2Proc.exitCode !== null) {
          throw new Error(`aria2c 启动失败 (exit ${aria2Proc.exitCode}): ${aria2Stderr}`)
        }
        await new Promise((r) => setTimeout(r, 120))
      }
    }

    const state: EngineState = {
      rpcPort: ports.rpcPort,
      samplePort: ports.samplePort,
      secret,
      helperProc,
      aria2Proc,
      aria2Version,
    }
    activeEngine = state
    return state
  })()

  try {
    return await enginePromise
  } catch (err) {
    enginePromise = null
    throw err
  }
}

async function listDirectories(targetPath?: string | null) {
  const cfg = await readConfig()
  const fallback = cfg.downloadDir
  let current = targetPath && targetPath.trim() ? path.resolve(targetPath.trim()) : fallback
  try {
    const stat = await fsp.stat(current)
    if (!stat.isDirectory()) current = path.dirname(current)
  } catch {
    current = os.homedir()
  }

  const parent = path.dirname(current)
  const entries = await fsp.readdir(current, { withFileTypes: true })
  const dirs = entries
    .filter((e) => e.isDirectory())
    .map((e) => ({ name: e.name, path: path.join(current, e.name) }))
    .sort((a, b) => a.name.localeCompare(b.name))

  const roots: Array<{ label: string; path: string }> = [
    { label: '当前下载目录', path: cfg.downloadDir },
    { label: '用户主目录', path: os.homedir() },
  ]
  const downloads = path.join(os.homedir(), 'Downloads')
  if (fs.existsSync(downloads)) {
    roots.push({ label: 'Downloads', path: downloads })
  }
  if (process.platform !== 'win32') {
    roots.push({ label: '根目录 /', path: '/' })
  }

  return {
    current,
    parent: parent !== current ? parent : null,
    roots,
    dirs,
  }
}

function getTaskFilePath(task: { dir?: string; files?: Array<{ path?: string }> }): string | null {
  const first = task.files?.[0]?.path
  if (first && first.trim()) return path.resolve(first)
  return null
}

function openWithOs(targetPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const cmd =
      process.platform === 'win32'
        ? 'explorer'
        : process.platform === 'darwin'
          ? 'open'
          : 'xdg-open'
    const child = spawn(cmd, [targetPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
    child.once('error', () => resolve(false))
    child.unref()
    setTimeout(() => resolve(true), 150)
  })
}

async function readPreviewInfo(filePath: string) {
  const resolved = path.resolve(filePath)
  const stat = await fsp.stat(resolved)
  const MAX_PREVIEW = 64 * 1024
  const toRead = Math.min(stat.size, MAX_PREVIEW)
  const handle = await fsp.open(resolved, 'r')
  try {
    const buf = Buffer.alloc(toRead)
    await handle.read(buf, 0, toRead, 0)
    let binary = false
    const checkLen = Math.min(toRead, 4096)
    for (let i = 0; i < checkLen; i++) {
      if (buf[i] === 0) {
        binary = true
        break
      }
    }
    return {
      path: resolved,
      name: path.basename(resolved),
      size: stat.size,
      binary,
      truncated: stat.size > MAX_PREVIEW,
      previewText: binary ? null : buf.toString('utf8'),
    }
  } finally {
    await handle.close()
  }
}

export default {
  async fetch(request: Request): Promise<Response> {
    if (process.argv.includes('--helper')) {
      return new Response('helper mode', { status: 400 })
    }

    const url = new URL(request.url)

    try {
      if (url.pathname === '/api/info') {
        const engine = await ensureEngine()
        const cfg = await readConfig()
        return Response.json({
          aria2Version: engine.aria2Version,
          rpcPort: engine.rpcPort,
          sampleUrl: `http://127.0.0.1:${engine.samplePort}/motrix-sample-test.bin`,
          config: cfg,
          dataDir: DATA_DIR,
        })
      }

      if (url.pathname === '/api/tasks') {
        const engine = await ensureEngine()
        const calls = [
          { methodName: 'aria2.tellActive', params: [`token:${engine.secret}`] },
          { methodName: 'aria2.tellWaiting', params: [`token:${engine.secret}`, 0, 100] },
          { methodName: 'aria2.tellStopped', params: [`token:${engine.secret}`, 0, 100] },
          { methodName: 'aria2.getGlobalStat', params: [`token:${engine.secret}`] },
        ]
        const results = (await rawRpcCall(engine.rpcPort, engine.secret, 'system.multicall', [
          calls,
        ])) as Array<[unknown]>

        const active = Array.isArray(results[0]?.[0]) ? results[0][0] : []
        const waiting = Array.isArray(results[1]?.[0]) ? results[1][0] : []
        const stopped = Array.isArray(results[2]?.[0]) ? results[2][0] : []
        const globalStat = results[3]?.[0] ?? {}

        return Response.json({ active, waiting, stopped, globalStat })
      }

      if (url.pathname === '/api/tasks/add' && request.method === 'POST') {
        const engine = await ensureEngine()
        const body = (await request.json()) as {
          url?: string
          dir?: string
          filename?: string
        }
        const rawUrl = (body.url ?? '').trim()
        if (!rawUrl) {
          return Response.json({ error: '请输入有效的下载链接' }, { status: 400 })
        }
        const cfg = await readConfig()
        const targetDir = (body.dir ?? '').trim() || cfg.downloadDir
        await fsp.mkdir(targetDir, { recursive: true })

        const options: Record<string, string> = { dir: targetDir }
        if (body.filename && body.filename.trim()) {
          options.out = body.filename.trim()
        }

        const gid = await rawRpcCall(engine.rpcPort, engine.secret, 'aria2.addUri', [
          [rawUrl],
          options,
        ])
        await rawRpcCall(engine.rpcPort, engine.secret, 'aria2.saveSession').catch(() => {})
        return Response.json({ ok: true, gid })
      }

      if (url.pathname === '/api/tasks/pause' && request.method === 'POST') {
        const engine = await ensureEngine()
        const { gid } = (await request.json()) as { gid?: string }
        if (!gid) return Response.json({ error: '缺少 gid' }, { status: 400 })
        await rawRpcCall(engine.rpcPort, engine.secret, 'aria2.forcePause', [gid])
        await rawRpcCall(engine.rpcPort, engine.secret, 'aria2.saveSession').catch(() => {})
        return Response.json({ ok: true, gid })
      }

      if (url.pathname === '/api/tasks/resume' && request.method === 'POST') {
        const engine = await ensureEngine()
        const { gid } = (await request.json()) as { gid?: string }
        if (!gid) return Response.json({ error: '缺少 gid' }, { status: 400 })
        await rawRpcCall(engine.rpcPort, engine.secret, 'aria2.unpause', [gid])
        await rawRpcCall(engine.rpcPort, engine.secret, 'aria2.saveSession').catch(() => {})
        return Response.json({ ok: true, gid })
      }

      if (url.pathname === '/api/tasks/remove' && request.method === 'POST') {
        const engine = await ensureEngine()
        const { gid, deleteFile } = (await request.json()) as { gid?: string; deleteFile?: boolean }
        if (!gid) return Response.json({ error: '缺少 gid' }, { status: 400 })

        let filePath: string | null = null
        try {
          const status = (await rawRpcCall(engine.rpcPort, engine.secret, 'aria2.tellStatus', [
            gid,
          ])) as { status?: string; dir?: string; files?: Array<{ path?: string }> }
          filePath = getTaskFilePath(status)
          if (status.status === 'active' || status.status === 'waiting' || status.status === 'paused') {
            await rawRpcCall(engine.rpcPort, engine.secret, 'aria2.forceRemove', [gid])
          }
        } catch {
          // ignore if already stopped
        }

        await rawRpcCall(engine.rpcPort, engine.secret, 'aria2.removeDownloadResult', [gid]).catch(
          () => {}
        )
        await rawRpcCall(engine.rpcPort, engine.secret, 'aria2.saveSession').catch(() => {})

        if (deleteFile && filePath && fs.existsSync(filePath)) {
          await fsp.unlink(filePath).catch(() => {})
          await fsp.unlink(`${filePath}.aria2`).catch(() => {})
        }

        return Response.json({ ok: true, gid })
      }

      if (url.pathname === '/api/tasks/purge' && request.method === 'POST') {
        const engine = await ensureEngine()
        await rawRpcCall(engine.rpcPort, engine.secret, 'aria2.purgeDownloadResult')
        await rawRpcCall(engine.rpcPort, engine.secret, 'aria2.saveSession').catch(() => {})
        return Response.json({ ok: true })
      }

      if (url.pathname === '/api/settings') {
        if (request.method === 'GET') {
          const cfg = await readConfig()
          return Response.json(cfg)
        }
        if (request.method === 'POST') {
          const engine = await ensureEngine()
          const body = (await request.json()) as Partial<MotrixConfig>
          const current = await readConfig()
          const nextDir =
            typeof body.downloadDir === 'string' && body.downloadDir.trim()
              ? path.resolve(body.downloadDir.trim())
              : current.downloadDir
          await fsp.mkdir(nextDir, { recursive: true })

          const nextConcurrent =
            typeof body.maxConcurrentDownloads === 'number'
              ? Math.max(1, Math.min(16, Math.floor(body.maxConcurrentDownloads)))
              : current.maxConcurrentDownloads

          const nextSplit =
            typeof body.split === 'number'
              ? Math.max(1, Math.min(64, Math.floor(body.split)))
              : current.split

          const nextLimit =
            typeof body.maxDownloadLimit === 'string' && body.maxDownloadLimit.trim()
              ? body.maxDownloadLimit.trim()
              : current.maxDownloadLimit

          const next: MotrixConfig = {
            downloadDir: nextDir,
            maxConcurrentDownloads: nextConcurrent,
            split: nextSplit,
            maxDownloadLimit: nextLimit,
          }
          await writeConfig(next)

          await rawRpcCall(engine.rpcPort, engine.secret, 'aria2.changeGlobalOption', [
            {
              dir: next.downloadDir,
              'max-concurrent-downloads': String(next.maxConcurrentDownloads),
              split: String(next.split),
              'max-overall-download-limit': next.maxDownloadLimit,
            },
          ])

          return Response.json(next)
        }
      }

      if (url.pathname === '/api/dirs') {
        const result = await listDirectories(url.searchParams.get('path'))
        return Response.json(result)
      }

      if (url.pathname === '/api/open-file' && request.method === 'POST') {
        const { path: targetPath } = (await request.json()) as { path?: string }
        if (!targetPath) return Response.json({ error: '缺少文件路径' }, { status: 400 })
        const resolved = path.resolve(targetPath)
        if (!fs.existsSync(resolved)) {
          return Response.json({ error: `文件不存在: ${resolved}` }, { status: 404 })
        }
        const preview = await readPreviewInfo(resolved)
        const launched = await openWithOs(resolved)
        return Response.json({ ok: true, launched, file: preview })
      }

      return Response.json({ error: 'Not found' }, { status: 404 })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return Response.json({ error: message }, { status: 500 })
    }
  },
}
