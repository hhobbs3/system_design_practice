import amqp from 'amqplib'
import { log } from './log.js'
import { photoQueue } from './photos.js'

// The upload request publishes one message and returns. Consumers are other
// processes. A stopped worker leaves the message here until a worker acks it.
// More web servers add publishers. More workers add consumers. Neither side
// copies the other's work onto itself.
export class QueueUnavailable extends Error {
  constructor(message) {
    super(message)
    this.name = 'QueueUnavailable'
  }
}

let channel = null
let connecting = null

async function connect() {
  const url = process.env.RABBITMQ_URL
  if (!url) throw new QueueUnavailable('RABBITMQ_URL is required')
  let connection
  try {
    connection = await amqp.connect(url, { timeout: 2000 })
  } catch (err) {
    throw new QueueUnavailable(err.message)
  }
  connection.on('error', (err) => {
    log('error', 'rabbitmq connection error', { error: err.message })
  })
  connection.on('close', () => {
    channel = null
    connecting = null
  })
  try {
    const next = await connection.createConfirmChannel()
    await next.assertQueue(photoQueue, { durable: true })
    next.on('error', (err) => {
      log('error', 'rabbitmq channel error', { error: err.message })
      channel = null
    })
    next.on('close', () => {
      channel = null
    })
    channel = next
    log('info', 'connected to rabbitmq', { queue: photoQueue })
    return next
  } catch (err) {
    connection.close().catch(() => {})
    throw new QueueUnavailable(err.message)
  }
}

function getChannel() {
  if (channel) return Promise.resolve(channel)
  if (!connecting) {
    connecting = connect()
      .then((created) => {
        connecting = null
        return created
      })
      .catch((err) => {
        connecting = null
        throw err
      })
  }
  return connecting
}

export async function publishPhotoJob(job) {
  const current = await getChannel()
  try {
    // The callback is registered before the broker can ack. waitForConfirms
    // misses an ack that arrives before it installs its own callback.
    await new Promise((resolve, reject) => {
      current.sendToQueue(
        photoQueue,
        Buffer.from(JSON.stringify(job)),
        { persistent: true, contentType: 'application/json' },
        (err) => {
          if (err) reject(err)
          else resolve()
        },
      )
    })
  } catch (err) {
    channel = null
    if (err instanceof QueueUnavailable) throw err
    throw new QueueUnavailable(err.message)
  }
}

export async function closeQueue() {
  const current = channel
  channel = null
  connecting = null
  if (!current) return
  try {
    await current.close()
    await current.connection.close()
  } catch {
    // The broker already dropped the connection.
  }
}
