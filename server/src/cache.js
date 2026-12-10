import { createClient } from 'redis'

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
    console.error(`redis command failed (${err.message})`)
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
    console.error(`redis error: ${err.message}`)
  })
  client.on('ready', () => {
    console.log('connected to redis')
  })

  const connecting = client.connect().catch((err) => {
    console.error(`redis stopped reconnecting (${err.message}); profile reads will use the database`)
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
