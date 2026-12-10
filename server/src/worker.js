import os from 'node:os'
import amqp from 'amqplib'
import sharp from 'sharp'
import { getOrigin, OriginObjectMissing, putOrigin } from './origin.js'
import { photoQueue } from './photos.js'

const hostname = os.hostname()
const url = process.env.RABBITMQ_URL
const token = process.env.REPLICATE_TOKEN
const delayMs = Number(process.env.WORKER_DELAY_MS ?? 2000)
const pathPattern = /^\/images\/photos\/\d+\/(?:original\.(?:jpg|png|webp)|resized\.jpg)$/

if (!url || !token) {
  console.error('RABBITMQ_URL and REPLICATE_TOKEN are required')
  process.exit(1)
}
if (!Number.isFinite(delayMs) || delayMs < 0) {
  console.error('WORKER_DELAY_MS must be a number of milliseconds')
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
  const job = parseJob(msg.content.toString())
  if (!job) {
    console.error(`worker ${hostname} dropped a photo job it could not read`)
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
    console.log(`worker ${hostname} resized user ${job.userId} for ${job.site}`)
  } catch (err) {
    if (stopped) return
    if (err.permanent || err instanceof OriginObjectMissing) {
      channel.ack(msg)
      console.error(`dropped photo job for user ${job.userId} (${err.message})`)
      return
    }
    channel.nack(msg, false, true)
    console.error(`photo job for user ${job.userId} will retry (${err.message})`)
  }
}

async function listen(current) {
  const channel = await current.createChannel()
  await channel.assertQueue(photoQueue, { durable: true })
  await channel.prefetch(1)
  console.log(`photo worker ${hostname} consuming ${photoQueue}`)
  channel.consume(photoQueue, (msg) => {
    if (!msg) return
    handle(channel, msg).catch((err) => {
      console.error(`photo job failed (${err.message})`)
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
      console.log(`worker ${hostname} connected to rabbitmq`)
      created.on('error', (err) => {
        console.error(`rabbitmq connection error (${err.message})`)
      })
      await new Promise((resolve, reject) => {
        created.on('close', resolve)
        listen(created).catch(reject)
      })
    } catch (err) {
      if (!stopped) console.error(`rabbitmq not ready (${err.message})`)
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
  console.error(`worker stopped (${err.message})`)
  process.exit(1)
})
