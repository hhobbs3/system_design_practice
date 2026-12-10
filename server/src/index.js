import { readFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import express from 'express'
import {
  createUser,
  deleteUser,
  getUserById,
  getUsers,
  isUnavailable,
  openDatabase,
  openPool,
  updateUser,
  withReplica,
} from './db.js'
import { closeCache, getCachedUser, invalidateUser, openCache, setCachedUser } from './cache.js'
import { parseUserBody } from './userInput.js'

const port = Number(process.env.PORT || 8080)
const staticDir = process.env.STATIC_DIR || path.join(import.meta.dirname, '../public')
const writeUrl = process.env.DATABASE_WRITE_URL
const readUrl = process.env.DATABASE_READ_URL
const redisUrl = process.env.REDIS_URL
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

function userId(req, res) {
  if (!/^\d+$/.test(req.params.id)) {
    res.status(400).json({ error: 'User id must be a number' })
    return null
  }
  return Number(req.params.id)
}

function markRole(res, role, fallback) {
  res.set('X-Db-Role', role)
  if (fallback) res.set('X-Db-Fallback', 'replica')
}

if (!writeUrl || !readUrl || !redisUrl) {
  console.error('DATABASE_WRITE_URL, DATABASE_READ_URL, and REDIS_URL are required')
  process.exit(1)
}

const primary = await openDatabase(writeUrl, 'primary')
const replica = openPool(readUrl, 'replica')
try {
  const { rows } = await replica.query('SELECT pg_is_in_recovery() AS recovery')
  console.log(`connected to replica (in recovery: ${rows[0].recovery})`)
} catch (err) {
  console.error(`replica not ready at startup (${err.message}); reads will use the primary until it is`)
}
const cache = await openCache(redisUrl)

const app = express()
app.set('json spaces', 2)

// The load balancer spreads requests. This header names the server that handled the one in hand.
app.use((_req, res, next) => {
  res.set('X-Server-Id', serverName)
  next()
})

// The browser does not keep API responses. Redis is the cache tier.
app.use('/api', (_req, res, next) => {
  res.set('Cache-Control', 'no-store')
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
    const read = await withReplica(replica, primary, (pool) => getUsers(pool))
    markRole(res, read.role, read.fallback)
    res.json(read.result)
  } catch (err) {
    next(err)
  }
})

app.post('/api/users', express.json({ limit: '32kb' }), async (req, res, next) => {
  const parsed = parseUserBody(req.body)
  if (parsed.error) {
    res.status(400).json({ error: parsed.error })
    return
  }
  try {
    const user = await createUser(primary, parsed.value)
    console.log(`insert user ${user.id} on primary`)
    markRole(res, 'primary', false)
    res.status(201).json(user)
  } catch (err) {
    next(err)
  }
})

app.get('/api/users/:id', async (req, res, next) => {
  const id = userId(req, res)
  if (id == null) return
  // Polls that wait for the replica skip the cache so a stale row is not stored.
  const bypass = req.get('X-Cache-Bypass') === '1'
  try {
    if (!bypass) {
      const cached = await getCachedUser(cache, id)
      if (cached.hit) {
        res.set('X-Cache', 'HIT')
        res.json(cached.user)
        return
      }
    }
    const read = await withReplica(replica, primary, (pool) => getUserById(pool, id))
    markRole(res, read.role, read.fallback)
    res.set('X-Cache', 'MISS')
    if (!read.result) {
      res.status(404).json({ error: 'User not found' })
      return
    }
    if (!bypass) await setCachedUser(cache, id, read.result)
    res.json(read.result)
  } catch (err) {
    next(err)
  }
})

app.put('/api/users/:id', express.json({ limit: '32kb' }), async (req, res, next) => {
  const id = userId(req, res)
  if (id == null) return
  const parsed = parseUserBody(req.body)
  if (parsed.error) {
    res.status(400).json({ error: parsed.error })
    return
  }
  try {
    const user = await updateUser(primary, id, parsed.value)
    await invalidateUser(cache, id)
    if (!user) {
      markRole(res, 'primary', false)
      res.status(404).json({ error: 'User not found' })
      return
    }
    console.log(`update user ${user.id} on primary`)
    markRole(res, 'primary', false)
    res.json(user)
  } catch (err) {
    next(err)
  }
})

app.delete('/api/users/:id', async (req, res, next) => {
  const id = userId(req, res)
  if (id == null) return
  try {
    const deleted = await deleteUser(primary, id)
    await invalidateUser(cache, id)
    if (!deleted) {
      markRole(res, 'primary', false)
      res.status(404).json({ error: 'User not found' })
      return
    }
    console.log(`delete user ${id} on primary`)
    markRole(res, 'primary', false)
    res.status(204).end()
  } catch (err) {
    next(err)
  }
})

// JS, CSS, and images live on the origin. The edge caches them. A request
// that still arrives here is the HTML document or the favicon, not those files.
function staticElsewhere(_req, res) {
  res
    .status(404)
    .type('text/plain')
    .send('This file is on the origin. The browser loads it through the edge.')
}

app.use('/assets', staticElsewhere)
app.use('/images', staticElsewhere)
app.use(express.static(staticDir))

app.use((req, res) => {
  if (req.path.startsWith('/api')) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  res.sendFile(path.join(staticDir, 'index.html'))
})

app.use((err, _req, res, _next) => {
  if (err.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Request body must be JSON' })
    return
  }
  console.error(err)
  if (isUnavailable(err)) {
    res.status(503).json({ error: 'Primary is unavailable' })
    return
  }
  res.status(500).json({ error: 'Database error' })
})

const server = app.listen(port, '0.0.0.0', () => {
  console.log(`web server listening on ${port}`)
})

function shutdown() {
  server.close(() => {
    try {
      closeCache(cache)
    } catch (err) {
      console.error(`redis close failed (${err.message})`)
    }
    Promise.all([primary.end(), replica.end()]).finally(() => process.exit(0))
  })
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
