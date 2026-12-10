import { listPending, markSent, openDatabase } from './db.js'

const site = process.env.SITE
const peerUrl = process.env.PEER_URL
const token = process.env.REPLICATE_TOKEN
const writeUrl = process.env.DATABASE_WRITE_URL
const delayMs = Number(process.env.SYNC_DELAY_MS || 2000)

if (!writeUrl || !peerUrl || !token) {
  console.error('DATABASE_WRITE_URL, PEER_URL, and REPLICATE_TOKEN are required')
  process.exit(1)
}
if (site !== 'east' && site !== 'west') {
  console.error('SITE must be east or west')
  process.exit(1)
}
if (!Number.isFinite(delayMs) || delayMs < 0) {
  console.error('SYNC_DELAY_MS must be a number of milliseconds')
  process.exit(1)
}

const pool = await openDatabase(writeUrl, 'primary')
console.log(`${site} sync sends writes to ${peerUrl} after ${delayMs}ms`)

let stopped = false

async function tick() {
  const rows = await listPending(pool, delayMs)
  for (const row of rows) {
    if (stopped) return
    const updatedAt = row.updated_at instanceof Date
      ? row.updated_at.toISOString()
      : row.updated_at
    try {
      const response = await fetch(`${peerUrl}/internal/replicate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Replicate-Token': token,
        },
        body: JSON.stringify({
          op: row.op,
          userId: row.user_id,
          payload: row.payload,
          updatedAt,
          originSite: site,
        }),
        signal: AbortSignal.timeout(3000),
      })
      if (!response.ok) {
        console.error(`peer returned ${response.status} for ${row.op} user ${row.user_id}`)
        continue
      }
      await markSent(pool, row.id)
      console.log(`copied ${row.op} user ${row.user_id} to ${peerUrl}`)
    } catch (err) {
      console.error(`copy of ${row.op} user ${row.user_id} failed (${err.message})`)
    }
  }
}

async function loop() {
  while (!stopped) {
    try {
      await tick()
    } catch (err) {
      console.error(`sync read failed (${err.message})`)
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
}

function shutdown() {
  stopped = true
  pool.end().finally(() => process.exit(0))
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)

loop()
