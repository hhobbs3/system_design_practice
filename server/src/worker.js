import os from 'node:os'
import amqp from 'amqplib'
import sharp from 'sharp'
import { log } from './log.js'
import { getOrigin, OriginObjectMissing, putOrigin } from './origin.js'
import { photoQueue } from './photos.js'

const hostname = os.hostname()
const url = process.env.RABBITMQ_URL
const token = process.env.REPLICATE_TOKEN
const delayMs = Number(process.env.WORKER_DELAY_MS ?? 2000)
const pathPattern = /^\/images\/photos\/\d+\/(?:original\.(?:jpg|png|webp)|resized\.jpg)$/

if (!url || !token) {
  log('error', 'missing configuration', { error: 'RABBITMQ_URL and REPLICATE_TOKEN are required' })
  process.exit(1)
}
if (!Number.isFinite(delayMs) || delayMs < 0) {
  log('error', 'missing configuration', { error: 'WORKER_DELAY_MS must be a number of milliseconds' })
  process.exit(1)
}

let stopped = false
let connection = null

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function parseJob(content) {
  let body
  try {
    body = JSON.parse(content)
  } catch {
    return null
  }
  if (!body || (body.site !== 'east' && body.site !== 'west')) return null
  if (typeof body.userId !== 'number' || !Number.isSafeInteger(body.userId) || body.userId < 1) {
    return null
  }
  if (typeof body.originalPath !== 'string' || typeof body.resizedPath !== 'string') return null
  if (!pathPattern.test(body.originalPath) || !pathPattern.test(body.resizedPath)) return null
  if (!body.originalPath.includes(`/${body.userId}/`) || !body.resizedPath.includes(`/${body.userId}/`)) {
    return null
  }
  return body
}

async function notifyReady(job) {
  let response
  try {
    response = await fetch(`http://${job.site}-lb/internal/photos/${job.userId}/ready`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Replicate-Token': token,
      },
      body: '{}',
      signal: AbortSignal.timeout(5000),
    })
  } catch (err) {
    throw new Error(err.message)
  }
  if (response.status === 404) {
    const missing = new Error(`user ${job.userId} is not on ${job.site}`)
    missing.permanent = true
    throw missing
  }
  if (!response.ok) throw new Error(`${job.site} returned ${response.status}`)
}

async function readOriginal(pathname) {
  let last
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await getOrigin(pathname)
    } catch (err) {
      last = err
      if (!(err instanceof OriginObjectMissing) || attempt === 4) throw err
      await sleep(200)
    }
  }
  throw last
}

async function resize(original) {
  try {
    // Cover crop to a square. This is the chapter's photo job (crop, sharpen,
    // blur) reduced to the one transformation the profile page shows.
    return await sharp(original)
      .rotate()
      .resize(256, 256, { fit: 'cover' })
      .jpeg({ quality: 80 })
      .toBuffer()
  } catch (err) {
    err.permanent = true
    throw err
  }
}

async function handle(channel, msg) {
  const started = Date.now()
  const job = parseJob(msg.content.toString())
  if (!job) {
    log('error', 'dropped photo job', {
      serverId: hostname,
      status: 'dropped',
      latencyMs: Date.now() - started,
      error: 'unreadable job',
    })
    channel.ack(msg)
    return
  }
  // Unacked while this runs, so the management UI can show the message.
  if (delayMs > 0) await sleep(delayMs)
  if (stopped) return
  try {
    const original = await readOriginal(job.originalPath)
    const resized = await resize(original)
    await putOrigin(job.resizedPath, resized, 'image/jpeg')
    await notifyReady(job)
    channel.ack(msg)
    log('info', 'resized photo', {
      serverId: hostname,
      site: job.site,
      userId: job.userId,
      status: 'ok',
      latencyMs: Date.now() - started,
    })
  } catch (err) {
    if (stopped) return
    const latencyMs = Date.now() - started
    if (err.permanent || err instanceof OriginObjectMissing) {
      channel.ack(msg)
      log('error', 'dropped photo job', {
        serverId: hostname,
        site: job.site,
        userId: job.userId,
        status: 'dropped',
        latencyMs,
        error: err.message,
      })
      return
    }
    channel.nack(msg, false, true)
    log('error', 'photo job will retry', {
      serverId: hostname,
      site: job.site,
      userId: job.userId,
      status: 'retry',
      latencyMs,
      error: err.message,
    })
  }
}

async function listen(current) {
  const channel = await current.createChannel()
  await channel.assertQueue(photoQueue, { durable: true })
  await channel.prefetch(1)
  log('info', 'consuming photo jobs', { serverId: hostname, queue: photoQueue })
  channel.consume(photoQueue, (msg) => {
    if (!msg) return
    handle(channel, msg).catch((err) => {
      log('error', 'photo job failed', { serverId: hostname, error: err.message })
    })
  })
}

async function run() {
  while (!stopped) {
    try {
      const created = await amqp.connect(url, { timeout: 3000 })
      if (stopped) {
        await created.close().catch(() => {})
        return
      }
      connection = created
      log('info', 'connected to rabbitmq', { serverId: hostname })
      created.on('error', (err) => {
        log('error', 'rabbitmq connection error', { serverId: hostname, error: err.message })
      })
      await new Promise((resolve, reject) => {
        created.on('close', resolve)
        listen(created).catch(reject)
      })
    } catch (err) {
      if (!stopped) log('error', 'rabbitmq not ready', { serverId: hostname, error: err.message })
      const current = connection
      connection = null
      if (current) await current.close().catch(() => {})
    }
    connection = null
    if (!stopped) await sleep(1000)
  }
}

function shutdown() {
  stopped = true
  const current = connection
  connection = null
  if (!current) {
    process.exit(0)
    return
  }
  // Closing returns unacked jobs to the queue.
  current.close().finally(() => process.exit(0))
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)

run().catch((err) => {
  log('error', 'worker stopped', { serverId: hostname, error: err.message })
  process.exit(1)
})
