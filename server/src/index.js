import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import express from 'express'
import { log } from './log.js'
import { openMetrics } from './metrics.js'
import {
  applyRemote,
  createUser,
  deleteUser,
  ensurePhotoColumns,
  getUserById,
  getUsers,
  isUnavailable,
  markPhotoReady,
  openDatabase,
  openPool,
  setPhoto,
  updateUser,
  withReplica,
} from './db.js'
import { closeCache, getCachedUser, invalidateUser, openCache, setCachedUser } from './cache.js'
import { OriginStoreError, putOrigin } from './origin.js'
import { photoPaths, photoTypes } from './photos.js'
import { closeQueue, publishPhotoJob, QueueUnavailable } from './queue.js'
import {
  SessionStoreUnavailable,
  clearSessionCookie,
  createSession,
  deleteSession,
  openSessions,
  parseSessionBody,
  readSession,
  readSessionCookie,
  sessionCookie,
} from './sessions.js'
import { parseUserBody } from './userInput.js'

const port = Number(process.env.PORT || 8080)
const site = process.env.SITE
const staticDir = process.env.STATIC_DIR || path.join(import.meta.dirname, '../public')
const writeUrl = process.env.DATABASE_WRITE_URL
const readUrl = process.env.DATABASE_READ_URL
const redisUrl = process.env.REDIS_URL
const sessionStoreName = process.env.SESSION_STORE || 'redis'
const serverName = process.env.SERVER_NAME || os.hostname()
const replicateToken = process.env.REPLICATE_TOKEN
const originUrl = process.env.ORIGIN_URL
const originToken = process.env.ORIGIN_TOKEN
const rabbitUrl = process.env.RABBITMQ_URL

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

function parseReplicate(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Request body must be JSON' }
  }
  if (body.op !== 'upsert' && body.op !== 'delete') return { error: 'Unknown replication op' }
  if (typeof body.userId !== 'number' || !Number.isSafeInteger(body.userId) || body.userId < 1) {
    return { error: 'User id must be a number' }
  }
  if (typeof body.updatedAt !== 'string' || Number.isNaN(Date.parse(body.updatedAt))) {
    return { error: 'updatedAt must be a timestamp' }
  }
  if (body.originSite !== 'east' && body.originSite !== 'west') {
    return { error: 'originSite must be east or west' }
  }
  if (body.originSite === site) return { error: 'A site does not replicate to itself' }
  if (body.op === 'delete') {
    return {
      value: {
        op: 'delete',
        userId: body.userId,
        updatedAt: body.updatedAt,
        originSite: body.originSite,
      },
    }
  }
  const parsed = parseUserBody(body.payload)
  if (parsed.error) return parsed
  if (!body.payload || body.payload.id !== body.userId) {
    return { error: 'payload id must match userId' }
  }
  return {
    value: {
      op: 'upsert',
      userId: body.userId,
      updatedAt: body.updatedAt,
      originSite: body.originSite,
      user: parsed.value,
    },
  }
}

function markRole(res, role, fallback) {
  res.set('X-Db-Role', role)
  if (fallback) res.set('X-Db-Fallback', 'replica')
}

if (!writeUrl || !readUrl || !redisUrl || !replicateToken || !originUrl || !originToken || !rabbitUrl) {
  log('error', 'missing configuration', {
    error: 'DATABASE_WRITE_URL, DATABASE_READ_URL, REDIS_URL, REPLICATE_TOKEN, ORIGIN_URL, ORIGIN_TOKEN, and RABBITMQ_URL are required',
  })
  process.exit(1)
}
if (site !== 'east' && site !== 'west') {
  log('error', 'missing configuration', { error: 'SITE must be east or west' })
  process.exit(1)
}
if (sessionStoreName !== 'redis' && sessionStoreName !== 'memory') {
  log('error', 'missing configuration', { error: 'SESSION_STORE must be redis or memory' })
  process.exit(1)
}

const primary = await openDatabase(writeUrl, 'primary')
await ensurePhotoColumns(primary)
const replica = openPool(readUrl, 'replica')
try {
  const { rows } = await replica.query('SELECT pg_is_in_recovery() AS recovery')
  log('info', 'connected to replica', { serverId: serverName, site, recovery: rows[0].recovery })
} catch (err) {
  log('error', 'replica not ready', { serverId: serverName, site, error: err.message })
}
const cache = await openCache(redisUrl)
const sessions = openSessions({ store: sessionStoreName, serverName, site, redis: cache })
const metrics = openMetrics({ sessions, site, serverName })

const app = express()
app.set('json spaces', 2)

// Health checks and scrapes stay out of the request log and the request rate.
const quietPaths = new Set(['/health', '/metrics'])

app.use((req, res, next) => {
  const header = req.get('X-Request-Id')
  const requestId = header && /^[A-Za-z0-9._-]{1,128}$/.test(header) ? header : randomUUID()
  req.requestId = requestId
  res.set('X-Request-Id', requestId)
  res.set('X-Server-Id', serverName)
  res.set('X-Site', site)
  const start = process.hrtime.bigint()
  res.on('finish', () => {
    if (quietPaths.has(req.path)) return
    const latencyMs = Math.round(Number(process.hrtime.bigint() - start) / 1e5) / 10
    const status = res.statusCode
    const level = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info'
    log(level, 'request', {
      requestId,
      serverId: serverName,
      site,
      method: req.method,
      path: req.path,
      status,
      latencyMs,
    })
    metrics.httpRequests.inc({ method: req.method, status: String(status) })
    metrics.httpDuration.observe({ method: req.method }, latencyMs / 1000)
  })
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
    site,
    memory: {
      rssBytes: process.memoryUsage().rss,
      limitBytes: readMemoryLimitBytes(),
    },
    cpuLimit: readCpuLimit(),
  })
})

app.get('/metrics', async (_req, res) => {
  try {
    res.set('Content-Type', metrics.register.contentType)
    res.end(await metrics.register.metrics())
  } catch (err) {
    log('error', 'metrics failed', { serverId: serverName, site, error: err.message })
    if (!res.headersSent) res.status(500).end()
  }
})

// The cookie is an id. The session record is in the shared store, so whichever
// web server receives the next request can read it.
app.use('/api/session', (_req, res, next) => {
  res.set('X-Session-Store', sessions.store)
  next()
})

app.get('/api/session', async (req, res, next) => {
  const cookie = readSessionCookie(req, sessions)
  try {
    const record = cookie.id ? await readSession(sessions, cookie.id) : null
    if (!record) {
      if (cookie.present) res.set('Set-Cookie', clearSessionCookie(sessions))
      res.set('X-Session', 'MISS')
      res.json({ signedIn: false, store: sessions.store })
      return
    }
    res.set('X-Session', 'HIT')
    res.set('X-Session-Created-By', record.createdBy)
    res.json({
      signedIn: true,
      userId: record.userId,
      createdBy: record.createdBy,
      store: sessions.store,
    })
  } catch (err) {
    next(err)
  }
})

app.post('/api/session', express.json({ limit: '32kb' }), async (req, res, next) => {
  const parsed = parseSessionBody(req.body)
  if (parsed.error) {
    res.status(400).json({ error: parsed.error })
    return
  }
  try {
    const read = await withReplica(replica, primary, (pool) => getUserById(pool, parsed.value))
    markRole(res, read.role, read.fallback)
    if (!read.result) {
      res.status(404).json({ error: 'User not found' })
      return
    }
    const previous = readSessionCookie(req, sessions)
    if (previous.id) await deleteSession(sessions, previous.id)
    const created = await createSession(sessions, parsed.value)
    log('info', 'session created', {
      requestId: req.requestId,
      serverId: serverName,
      site,
      userId: created.userId,
      store: sessions.store,
    })
    res.set('Set-Cookie', sessionCookie(sessions, created.id))
    res.set('X-Session', 'HIT')
    res.set('X-Session-Created-By', created.createdBy)
    res.status(201).json({
      signedIn: true,
      userId: created.userId,
      createdBy: created.createdBy,
      store: sessions.store,
      sessionId: created.id,
    })
  } catch (err) {
    next(err)
  }
})

app.delete('/api/session', async (req, res, next) => {
  const cookie = readSessionCookie(req, sessions)
  try {
    if (cookie.id) await deleteSession(sessions, cookie.id)
    res.set('Set-Cookie', clearSessionCookie(sessions))
    res.status(204).end()
  } catch (err) {
    next(err)
  }
})

app.all('/api/session', (_req, res) => {
  res.status(404).json({ error: 'Not found' })
})

// The other site's sync process calls this through that site's load balancer.
// The public router does not forward /internal/. A successful apply is stored
// in this site's Redis so a profile read does not wait on the replica.
app.post('/internal/replicate', express.json({ limit: '32kb' }), async (req, res, next) => {
  if (req.get('X-Replicate-Token') !== replicateToken) {
    res.status(401).json({ error: 'Replication token was rejected' })
    return
  }
  const parsed = parseReplicate(req.body)
  if (parsed.error) {
    res.status(400).json({ error: parsed.error })
    return
  }
  try {
    const result = await applyRemote(primary, parsed.value)
    if (result.applied && result.user) {
      await setCachedUser(cache, result.user.id, result.user)
      log('info', 'applied replicate', {
        requestId: req.requestId,
        serverId: serverName,
        site,
        op: parsed.value.op,
        userId: parsed.value.userId,
        originSite: parsed.value.originSite,
      })
    } else if (result.applied) {
      await invalidateUser(cache, parsed.value.userId)
      log('info', 'applied replicate', {
        requestId: req.requestId,
        serverId: serverName,
        site,
        op: 'delete',
        userId: parsed.value.userId,
        originSite: parsed.value.originSite,
      })
    } else {
      log('info', 'skipped replicate', {
        requestId: req.requestId,
        serverId: serverName,
        site,
        op: parsed.value.op,
        userId: parsed.value.userId,
        originSite: parsed.value.originSite,
      })
    }
    res.status(204).end()
  } catch (err) {
    next(err)
  }
})

// The worker on the backbone calls this through the site load balancer.
// The public router does not forward /internal/.
app.post('/internal/photos/:id/ready', express.json({ limit: '4kb' }), async (req, res, next) => {
  if (req.get('X-Replicate-Token') !== replicateToken) {
    res.status(401).json({ error: 'Replication token was rejected' })
    return
  }
  const id = userId(req, res)
  if (id == null) return
  try {
    const user = await markPhotoReady(primary, id, site)
    if (!user) {
      res.status(404).json({ error: 'User not found' })
      return
    }
    await setCachedUser(cache, id, user)
    log('info', 'photo ready', { requestId: req.requestId, serverId: serverName, site, userId: id })
    res.status(204).end()
  } catch (err) {
    next(err)
  }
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
    const user = await createUser(primary, parsed.value, site)
    log('info', 'insert user', { requestId: req.requestId, serverId: serverName, site, userId: user.id })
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
        metrics.cacheLookups.inc({ result: 'hit' })
        res.set('X-Cache', 'HIT')
        res.json(cached.user)
        return
      }
    }
    const read = await withReplica(replica, primary, (pool) => getUserById(pool, id))
    markRole(res, read.role, read.fallback)
    res.set('X-Cache', 'MISS')
    if (!bypass) metrics.cacheLookups.inc({ result: 'miss' })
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
    const user = await updateUser(primary, id, parsed.value, site)
    await invalidateUser(cache, id)
    if (!user) {
      markRole(res, 'primary', false)
      res.status(404).json({ error: 'User not found' })
      return
    }
    log('info', 'update user', { requestId: req.requestId, serverId: serverName, site, userId: user.id })
    markRole(res, 'primary', false)
    res.json(user)
  } catch (err) {
    next(err)
  }
})

// The response is 202 because the resized file does not exist yet. The worker
// writes it and then calls /internal/photos/:id/ready on this site.
app.post('/api/users/:id/photo', express.raw({ type: () => true, limit: '5mb' }), async (req, res, next) => {
  const id = userId(req, res)
  if (id == null) return
  const contentType = (req.get('Content-Type') || '').split(';')[0].trim().toLowerCase()
  const ext = photoTypes[contentType]
  if (!ext) {
    res.status(400).json({ error: 'Photo must be a JPEG, PNG, or WebP' })
    return
  }
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
    res.status(400).json({ error: 'Photo is empty' })
    return
  }
  const paths = photoPaths(id, ext)
  try {
    const existing = await getUserById(primary, id)
    if (!existing) {
      markRole(res, 'primary', false)
      res.status(404).json({ error: 'User not found' })
      return
    }
    // Publish before the row change. A broker that is down leaves the profile
    // as it was. The worker waits before it reads the original, so the PUT and
    // the status update land first.
    await publishPhotoJob({
      userId: id,
      site,
      originalPath: paths.originalPath,
      resizedPath: paths.resizedPath,
    })
    await putOrigin(paths.originalPath, req.body, contentType)
    const user = await setPhoto(primary, id, { status: 'processing', ext }, site)
    if (!user) {
      markRole(res, 'primary', false)
      res.status(404).json({ error: 'User not found' })
      return
    }
    await setCachedUser(cache, id, user)
    log('info', 'published photo job', { requestId: req.requestId, serverId: serverName, site, userId: id })
    markRole(res, 'primary', false)
    res.status(202).json(user)
  } catch (err) {
    next(err)
  }
})

app.delete('/api/users/:id', async (req, res, next) => {
  const id = userId(req, res)
  if (id == null) return
  try {
    const deleted = await deleteUser(primary, id, site)
    await invalidateUser(cache, id)
    if (!deleted) {
      markRole(res, 'primary', false)
      res.status(404).json({ error: 'User not found' })
      return
    }
    log('info', 'delete user', { requestId: req.requestId, serverId: serverName, site, userId: id })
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

app.use((err, req, res, _next) => {
  if (err.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Request body must be JSON' })
    return
  }
  if (err.type === 'entity.too.large') {
    const message = req.path.endsWith('/photo')
      ? 'Photo must be 5 MB or smaller'
      : 'Request body is too large'
    res.status(413).json({ error: message })
    return
  }
  if (err instanceof QueueUnavailable) {
    log('error', 'photo queue unavailable', {
      requestId: req.requestId,
      serverId: serverName,
      site,
      error: err.message,
    })
    res.status(503).json({ error: 'Queue is unavailable' })
    return
  }
  if (err instanceof OriginStoreError) {
    log('error', 'origin store failed', {
      requestId: req.requestId,
      serverId: serverName,
      site,
      error: err.message,
    })
    res.status(502).json({ error: 'Origin did not store the photo' })
    return
  }
  if (err instanceof SessionStoreUnavailable) {
    log('error', 'session store unavailable', {
      requestId: req.requestId,
      serverId: serverName,
      site,
      error: err.message,
    })
    res.status(503).json({ error: 'Session store is unavailable' })
    return
  }
  log('error', 'request failed', {
    requestId: req.requestId,
    serverId: serverName,
    site,
    error: err.message,
  })
  if (isUnavailable(err)) {
    res.status(503).json({ error: 'Primary is unavailable' })
    return
  }
  res.status(500).json({ error: 'Database error' })
})

const server = app.listen(port, '0.0.0.0', () => {
  log('info', 'web server listening', { serverId: serverName, site, port })
})

function shutdown() {
  server.close(() => {
    try {
      closeCache(cache)
    } catch (err) {
      log('error', 'redis close failed', { serverId: serverName, site, error: err.message })
    }
    Promise.all([closeQueue(), primary.end(), replica.end()]).finally(() => process.exit(0))
  })
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
