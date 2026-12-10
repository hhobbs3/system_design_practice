import { log } from './log.js'
import { listPending, markSent, openDatabase } from './db.js'

const site = process.env.SITE
const peerUrl = process.env.PEER_URL
const token = process.env.REPLICATE_TOKEN
const writeUrl = process.env.DATABASE_WRITE_URL
const delayMs = Number(process.env.SYNC_DELAY_MS || 2000)

if (!writeUrl || !peerUrl || !token) {
  log('error', 'missing configuration', {
    error: 'DATABASE_WRITE_URL, PEER_URL, and REPLICATE_TOKEN are required',
  })
  process.exit(1)
}
if (site !== 'east' && site !== 'west') {
  log('error', 'missing configuration', { error: 'SITE must be east or west' })
  process.exit(1)
}
if (!Number.isFinite(delayMs) || delayMs < 0) {
  log('error', 'missing configuration', { error: 'SYNC_DELAY_MS must be a number of milliseconds' })
  process.exit(1)
}

const pool = await openDatabase(writeUrl, 'primary')
log('info', 'sync started', { site, peer: peerUrl, delayMs })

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
        log('error', 'peer rejected write', {
          site,
          op: row.op,
          userId: row.user_id,
          status: response.status,
          peer: peerUrl,
        })
        continue
      }
      await markSent(pool, row.id)
      log('info', 'copied write', { site, op: row.op, userId: row.user_id, peer: peerUrl })
    } catch (err) {
      log('error', 'copy failed', {
        site,
        op: row.op,
        userId: row.user_id,
        peer: peerUrl,
        error: err.message,
      })
    }
  }
}

async function loop() {
  while (!stopped) {
    try {
      await tick()
    } catch (err) {
      log('error', 'sync read failed', { site, error: err.message })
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
