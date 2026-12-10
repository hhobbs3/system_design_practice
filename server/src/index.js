import { readFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import express from 'express'
import { getUserById, getUsers, openDatabase } from './db.js'

const port = Number(process.env.PORT || 8080)
const staticDir = process.env.STATIC_DIR || path.join(import.meta.dirname, '../public')
const databaseUrl = process.env.DATABASE_URL
const serverName = process.env.SERVER_NAME || os.hostname()

function readFirst(paths) {
  for (const file of paths) {
    try {
      return readFileSync(file, 'utf8').trim()
    } catch {
      // This cgroup layout is not the one the container is using.
    }
  }
  return null
}

function readMemoryLimitBytes() {
  const raw = readFirst([
    '/sys/fs/cgroup/memory.max',
    '/sys/fs/cgroup/memory/memory.limit_in_bytes',
  ])
  if (raw == null || raw === 'max') return null
  const value = Number(raw)
  // A real cap fits in a safe integer. cgroup v1 uses a huge sentinel for "no limit".
  if (!Number.isSafeInteger(value) || value <= 0) return null
  return value
}

function readCpuLimit() {
  const raw = readFirst(['/sys/fs/cgroup/cpu.max'])
  if (raw) {
    const [quota, period] = raw.split(/\s+/)
    if (quota === 'max') return null
    const cpus = Number(quota) / Number(period)
    if (!Number.isFinite(cpus) || cpus <= 0) return null
    return Math.round(cpus * 100) / 100
  }
  const quotaRaw = readFirst(['/sys/fs/cgroup/cpu/cpu.cfs_quota_us'])
  const periodRaw = readFirst(['/sys/fs/cgroup/cpu/cpu.cfs_period_us'])
  if (quotaRaw == null || periodRaw == null) return null
  const quota = Number(quotaRaw)
  if (quota < 0) return null
  const cpus = quota / Number(periodRaw)
  if (!Number.isFinite(cpus) || cpus <= 0) return null
  return Math.round(cpus * 100) / 100
}

if (!databaseUrl) {
  console.error('DATABASE_URL is required')
  process.exit(1)
}

const db = await openDatabase(databaseUrl)
const app = express()
app.set('json spaces', 2)

// The load balancer spreads requests. This header names the server that handled the one in hand.
app.use((_req, res, next) => {
  res.set('X-Server-Id', serverName)
  next()
})

app.get('/health', (_req, res) => {
  res.json({
    server: serverName,
    memory: {
      rssBytes: process.memoryUsage().rss,
      limitBytes: readMemoryLimitBytes(),
    },
    cpuLimit: readCpuLimit(),
  })
})

app.get('/api/users', async (_req, res, next) => {
  try {
    res.json(await getUsers(db))
  } catch (err) {
    next(err)
  }
})

app.get('/api/users/:id', async (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) {
    res.status(400).json({ error: 'User id must be a number' })
    return
  }
  try {
    const user = await getUserById(db, Number(req.params.id))
    if (!user) {
      res.status(404).json({ error: 'User not found' })
      return
    }
    res.json(user)
  } catch (err) {
    next(err)
  }
})

app.use(express.static(staticDir))

app.use((req, res) => {
  if (req.path.startsWith('/api')) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  res.sendFile(path.join(staticDir, 'index.html'))
})

app.use((err, _req, res, _next) => {
  console.error(err)
  res.status(500).json({ error: 'Database error' })
})

const server = app.listen(port, '0.0.0.0', () => {
  console.log(`web server listening on ${port}`)
})

function shutdown() {
  server.close(() => {
    db.end().finally(() => process.exit(0))
  })
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
