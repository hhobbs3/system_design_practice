import { randomBytes } from 'node:crypto'
import { log } from './log.js'

const ttlSeconds = 60 * 60

// A stateful web server keeps the session map in its own process. The load
// balancer then has to keep sending that browser to the same machine. That
// is ip_hash in nginx/nginx.sticky.conf, selected by sites/docker-compose.sticky.yml.
// Stop the process and the map goes with it, so the sign-in is gone.
//
// The running configuration stores the same record in Redis at session:<id>
// for one hour. web1 and web2 in one site share REDIS_URL, so the next request
// can land on either server. The other site has its own Redis. The cookie
// name is sid-east or sid-west, so a sign-in on one site is not sent to the
// other, and it is not cleared when that other site has never seen it.
//
// The profile cache is a copy of a PostgreSQL row. A session is the record
// of who is signed in, and this store is the only copy. A stopped Redis
// cannot answer sign-in.

export class SessionStoreUnavailable extends Error {
  constructor(message) {
    super(message)
    this.name = 'SessionStoreUnavailable'
  }
}

export function openSessions({ store, serverName, site, redis }) {
  if (store !== 'redis' && store !== 'memory') {
    throw new Error('SESSION_STORE must be redis or memory')
  }
  if (site !== 'east' && site !== 'west') {
    throw new Error('SITE must be east or west')
  }
  log('info', store === 'memory' ? 'sessions are in memory' : 'sessions are in redis', {
    serverId: serverName,
    site,
    store,
  })
  return {
    store,
    serverName,
    site,
    cookieName: `sid-${site}`,
    redis,
    memory: new Map(),
  }
}

export function parseSessionBody(body) {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Request body must be JSON' }
  }
  const { userId } = body
  if (typeof userId !== 'number' || !Number.isSafeInteger(userId) || userId < 1) {
    return { error: 'User id must be a number' }
  }
  return { value: userId }
}

export function readSessionCookie(req, sessions) {
  const header = req.get('cookie')
  if (!header) return { present: false, id: null }
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    const key = part.slice(0, eq).trim()
    if (key !== sessions.cookieName) continue
    let value = part.slice(eq + 1).trim()
    try {
      value = decodeURIComponent(value)
    } catch {
      return { present: true, id: null }
    }
    if (!/^[a-f0-9]{32}$/.test(value)) return { present: true, id: null }
    return { present: true, id: value }
  }
  return { present: false, id: null }
}

export function sessionCookie(sessions, id) {
  return `${sessions.cookieName}=${id}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${ttlSeconds}`
}

export function clearSessionCookie(sessions) {
  return `${sessions.cookieName}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`
}

export async function createSession(sessions, userId) {
  const id = randomBytes(16).toString('hex')
  const record = { userId, createdBy: sessions.serverName }
  if (sessions.store === 'memory') {
    sessions.memory.set(id, {
      ...record,
      expiresAt: Date.now() + ttlSeconds * 1000,
    })
    return { id, ...record }
  }
  await command(sessions.redis, (redis) => redis.set(redisKey(id), JSON.stringify(record), { EX: ttlSeconds }))
  return { id, ...record }
}

export async function readSession(sessions, id) {
  if (sessions.store === 'memory') {
    const row = sessions.memory.get(id)
    if (!row) return null
    if (row.expiresAt <= Date.now()) {
      sessions.memory.delete(id)
      return null
    }
    return { userId: row.userId, createdBy: row.createdBy }
  }
  const raw = await command(sessions.redis, (redis) => redis.get(redisKey(id)))
  if (raw == null) return null
  try {
    const row = JSON.parse(raw)
    if (!row || typeof row.userId !== 'number' || typeof row.createdBy !== 'string') return null
    return { userId: row.userId, createdBy: row.createdBy }
  } catch {
    return null
  }
}

export async function deleteSession(sessions, id) {
  if (!id) return
  if (sessions.store === 'memory') {
    sessions.memory.delete(id)
    return
  }
  await command(sessions.redis, (redis) => redis.del(redisKey(id)))
}

function redisKey(id) {
  return `session:${id}`
}

// The gauge on /metrics. Both web servers scan the same Redis, so the
// dashboard keeps one value per site instead of adding the scrapes.
export async function countSessions(sessions) {
  if (sessions.store === 'memory') {
    const now = Date.now()
    let count = 0
    for (const row of sessions.memory.values()) {
      if (row.expiresAt > now) count += 1
    }
    return count
  }
  if (!sessions.redis?.isReady) return null
  try {
    const redis = sessions.redis.withAbortSignal(AbortSignal.timeout(2000))
    let cursor = '0'
    let count = 0
    do {
      const result = await redis.scan(cursor, { MATCH: 'session:*', COUNT: 100 })
      cursor = String(result.cursor)
      const keys = Array.isArray(result.keys) ? result.keys : []
      count += keys.length
    } while (cursor !== '0')
    return count
  } catch {
    return null
  }
}

async function command(client, fn) {
  if (!client.isReady) throw new SessionStoreUnavailable('redis is not connected')
  try {
    return await fn(client.withAbortSignal(AbortSignal.timeout(1000)))
  } catch (err) {
    throw new SessionStoreUnavailable(err.message)
  }
}
