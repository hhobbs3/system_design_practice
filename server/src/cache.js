import { createClient } from 'redis'
import { log } from './log.js'

const ttlSeconds = 60

// Redis holds a copy of a profile, not the user row. The row stays in
// PostgreSQL, which is why a stopped cache, an expired key, or an eviction
// still leaves the directory intact.
//
// The Redis service sets maxmemory and maxmemory-policy allkeys-lru. When the
// cache is full, Redis drops the least recently used key to make room. A
// stored profile also expires after 60 seconds. The next read loads the row
// from the database and stores it again.

function key(id) {
  return `user:${id}`
}

function bounded(client) {
  return client.withAbortSignal(AbortSignal.timeout(1000))
}

async function run(client, fn) {
  if (!client.isReady) return null
  try {
    return await fn(bounded(client))
  } catch (err) {
    log('error', 'redis command failed', { error: err.message })
    return null
  }
}

export async function openCache(url) {
  const client = createClient({
    url,
    disableOfflineQueue: true,
    socket: {
      connectTimeout: 1000,
      reconnectStrategy(retries) {
        return Math.min(retries * 200, 2000)
      },
    },
  })

  let lastLog = 0
  client.on('error', (err) => {
    const now = Date.now()
    if (now - lastLog < 5000) return
    lastLog = now
    log('error', 'redis error', { error: err.message })
  })
  client.on('ready', () => {
    log('info', 'connected to redis', { site: process.env.SITE, serverId: process.env.SERVER_NAME })
  })

  const connecting = client.connect().catch((err) => {
    log('error', 'redis stopped reconnecting', { error: err.message })
  })
  await Promise.race([
    connecting,
    new Promise((resolve) => setTimeout(resolve, 5000)),
  ])
  return client
}

export function closeCache(client) {
  client.destroy()
}

export async function getCachedUser(client, id) {
  const raw = await run(client, (redis) => redis.get(key(id)))
  if (raw == null) return { hit: false }
  try {
    const user = JSON.parse(raw)
    if (!user || typeof user !== 'object') return { hit: false }
    return { hit: true, user }
  } catch {
    return { hit: false }
  }
}

export async function setCachedUser(client, id, user) {
  await run(client, (redis) => redis.set(key(id), JSON.stringify(user), { EX: ttlSeconds }))
}

export async function invalidateUser(client, id) {
  await run(client, (redis) => redis.del(key(id)))
}
