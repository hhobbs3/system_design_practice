import pg from 'pg'
import { log } from './log.js'
import { photoPaths } from './photos.js'

const { Pool } = pg

const userSelect = `
  SELECT
    u.id,
    u.first_name,
    u.last_name,
    u.origin_site,
    u.updated_at,
    u.photo_status,
    u.photo_ext,
    a.street_address,
    a.city,
    a.state,
    a.postal_code
  FROM users u
  JOIN addresses a ON a.user_id = u.id
`

const unavailableCodes = new Set([
  '08000',
  '08001',
  '08003',
  '08004',
  '08006',
  '08007',
  '57P01',
  '57P02',
  '57P03',
  '53300',
])

export function openPool(connectionString, role) {
  const pool = new Pool({
    connectionString,
    max: 2,
    connectionTimeoutMillis: 1000,
    application_name: `directory-${role}`,
  })
  pool.on('error', (err) => {
    log('error', 'postgres pool error', { site: process.env.SITE, role, error: err.message })
  })
  return pool
}

// Volumes created before profile photos have no photo columns. Fresh volumes
// already match db/schema.sql, and these statements leave that schema as it is.
export async function ensurePhotoColumns(pool) {
  const client = await pool.connect()
  try {
    await client.query('SELECT pg_advisory_lock(7422)')
    await client.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS photo_status TEXT')
    await client.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS photo_ext TEXT')
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'users_photo_check'
        ) THEN
          ALTER TABLE users ADD CONSTRAINT users_photo_check CHECK (
            (photo_status IS NULL AND photo_ext IS NULL)
            OR (
              photo_status IN ('processing', 'ready')
              AND photo_ext IN ('jpg', 'png', 'webp')
            )
          );
        END IF;
      END $$
    `)
  } finally {
    await client.query('SELECT pg_advisory_unlock(7422)').catch(() => {})
    client.release()
  }
}

export async function openDatabase(connectionString, role) {
  const pool = openPool(connectionString, role)
  const started = Date.now()
  let lastError

  while (Date.now() - started < 30_000) {
    try {
      const { rows } = await pool.query('SELECT COUNT(*)::int AS count FROM users')
      log('info', 'connected to postgres', {
        site: process.env.SITE,
        role,
        users: rows[0].count,
      })
      return pool
    } catch (err) {
      lastError = err
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }

  await pool.end()
  throw lastError
}

// Reads prefer the replica. A dead replica is not a failed request: the same
// query runs on the primary, which already has the rows it streamed out.
export async function withReplica(replica, primary, fn) {
  try {
    const result = await fn(replica)
    return { role: 'replica', fallback: false, result }
  } catch (err) {
    if (!isUnavailable(err)) throw err
    log('error', 'replica read failed', { site: process.env.SITE, error: err.message })
    const result = await fn(primary)
    return { role: 'primary', fallback: true, result }
  }
}

export function isUnavailable(err) {
  if (!err) return false
  if (unavailableCodes.has(err.code)) return true
  if (/^(ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|EPIPE|EHOSTUNREACH|EAI_AGAIN)$/.test(err.code)) {
    return true
  }
  return /ECONNREFUSED|Connection terminated|timeout exceeded|starting up|shutting down|Connection refused|could not connect/i.test(err.message ?? '')
}

export async function getUsers(pool) {
  const { rows } = await pool.query(`
    ${userSelect}
    ORDER BY u.last_name, u.first_name
  `)
  const phones = await phonesByUser(pool)
  return rows.map((row) => toUser(row, phones.get(row.id) ?? []))
}

export async function getUserById(pool, id) {
  const { rows } = await pool.query(`
    ${userSelect}
    WHERE u.id = $1
  `, [id])
  if (rows.length === 0) return null
  const phones = await phonesByUser(pool, id)
  return toUser(rows[0], phones.get(id) ?? [])
}

export async function createUser(pool, input, site) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // The lock is local to this primary. The other site can hand out the same
    // id at the same moment. The copy then keeps whichever updated_at is later.
    await client.query('SELECT pg_advisory_xact_lock($1)', [7421])
    const inserted = await client.query(`
      INSERT INTO users (id, first_name, last_name)
      SELECT COALESCE(MAX(id), 0) + 1, $1, $2 FROM users
      RETURNING id
    `, [input.firstName, input.lastName])
    const id = inserted.rows[0].id
    await insertAddress(client, id, input.address)
    await replacePhones(client, id, input.phoneNumbers)
    const user = await stampAndEnqueue(client, id, site, 'upsert')
    await client.query('COMMIT')
    return user
  } catch (err) {
    await rollback(client)
    throw err
  } finally {
    client.release()
  }
}

export async function updateUser(pool, id, input, site) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const updated = await client.query(`
      UPDATE users
      SET first_name = $1, last_name = $2
      WHERE id = $3
    `, [input.firstName, input.lastName, id])
    if (updated.rowCount === 0) {
      await client.query('ROLLBACK')
      return null
    }
    const address = await client.query(`
      UPDATE addresses
      SET street_address = $1, city = $2, state = $3, postal_code = $4
      WHERE user_id = $5
    `, [
      input.address.streetAddress,
      input.address.city,
      input.address.state,
      input.address.postalCode,
      id,
    ])
    if (address.rowCount === 0) await insertAddress(client, id, input.address)
    await replacePhones(client, id, input.phoneNumbers)
    const user = await stampAndEnqueue(client, id, site, 'upsert')
    await client.query('COMMIT')
    return user
  } catch (err) {
    await rollback(client)
    throw err
  } finally {
    client.release()
  }
}

export async function deleteUser(pool, id, site) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('DELETE FROM phone_numbers WHERE user_id = $1', [id])
    await client.query('DELETE FROM addresses WHERE user_id = $1', [id])
    const deleted = await client.query('DELETE FROM users WHERE id = $1', [id])
    if (deleted.rowCount === 0) {
      await client.query('ROLLBACK')
      return null
    }
    const updatedAt = await clock(client)
    await writeTombstone(client, id, updatedAt, site)
    await enqueue(client, 'delete', id, null, updatedAt)
    await client.query('COMMIT')
    return { id, updatedAt: updatedAt.toISOString(), originSite: site }
  } catch (err) {
    await rollback(client)
    throw err
  } finally {
    client.release()
  }
}

// photo is { status, ext } or null. The outbox row is the whole user, so the
// other site learns the status through the same copy as any other write.
export async function setPhoto(pool, id, photo, site) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const updated = await client.query(`
      UPDATE users
      SET photo_status = $1, photo_ext = $2
      WHERE id = $3
    `, [photo ? photo.status : null, photo ? photo.ext : null, id])
    if (updated.rowCount === 0) {
      await client.query('ROLLBACK')
      return null
    }
    const user = await stampAndEnqueue(client, id, site, 'upsert')
    await client.query('COMMIT')
    return user
  } catch (err) {
    await rollback(client)
    throw err
  } finally {
    client.release()
  }
}

// The worker calls this after the resized object is on the origin. A second
// delivery of the same job leaves the row as it is.
export async function markPhotoReady(pool, id, site) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const current = await client.query(
      'SELECT photo_status, photo_ext FROM users WHERE id = $1',
      [id],
    )
    if (current.rowCount === 0 || current.rows[0].photo_ext == null) {
      await client.query('ROLLBACK')
      return null
    }
    if (current.rows[0].photo_status === 'ready') {
      await client.query('COMMIT')
      return getUserById(pool, id)
    }
    await client.query(`UPDATE users SET photo_status = 'ready' WHERE id = $1`, [id])
    const user = await stampAndEnqueue(client, id, site, 'upsert')
    await client.query('COMMIT')
    return user
  } catch (err) {
    await rollback(client)
    throw err
  } finally {
    client.release()
  }
}

// The other site already committed this write. Apply it here without enqueueing
// a copy back. A newer local row, or a newer delete, wins.
export async function applyRemote(pool, event) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const incoming = new Date(event.updatedAt)
    const tomb = await client.query(
      'SELECT updated_at FROM user_deletes WHERE user_id = $1',
      [event.userId],
    )
    const tombAt = tomb.rows[0] ? new Date(tomb.rows[0].updated_at) : null
    const local = await client.query(
      'SELECT updated_at FROM users WHERE id = $1',
      [event.userId],
    )
    const localAt = local.rows[0] ? new Date(local.rows[0].updated_at) : null

    if (event.op === 'delete') {
      if ((localAt && localAt > incoming) || (tombAt && tombAt > incoming)) {
        await client.query('COMMIT')
        return { applied: false }
      }
      await client.query('DELETE FROM phone_numbers WHERE user_id = $1', [event.userId])
      await client.query('DELETE FROM addresses WHERE user_id = $1', [event.userId])
      await client.query('DELETE FROM users WHERE id = $1', [event.userId])
      await writeTombstone(client, event.userId, incoming, event.originSite)
      await client.query('COMMIT')
      return { applied: true, user: null }
    }

    if ((tombAt && tombAt >= incoming) || (localAt && localAt > incoming)) {
      await client.query('COMMIT')
      return { applied: false }
    }
    const user = event.user
    await client.query(`
      INSERT INTO users (id, first_name, last_name, origin_site, updated_at, photo_status, photo_ext)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (id) DO UPDATE SET
        first_name = EXCLUDED.first_name,
        last_name = EXCLUDED.last_name,
        origin_site = EXCLUDED.origin_site,
        updated_at = EXCLUDED.updated_at,
        photo_status = EXCLUDED.photo_status,
        photo_ext = EXCLUDED.photo_ext
    `, [
      event.userId,
      user.firstName,
      user.lastName,
      event.originSite,
      incoming,
      user.photo ? user.photo.status : null,
      user.photo ? user.photo.ext : null,
    ])
    await client.query('DELETE FROM phone_numbers WHERE user_id = $1', [event.userId])
    await client.query('DELETE FROM addresses WHERE user_id = $1', [event.userId])
    await insertAddress(client, event.userId, user.address)
    await replacePhones(client, event.userId, user.phoneNumbers)
    await client.query('DELETE FROM user_deletes WHERE user_id = $1', [event.userId])
    await client.query('COMMIT')
  } catch (err) {
    await rollback(client)
    throw err
  } finally {
    client.release()
  }
  const user = await getUserById(pool, event.userId)
  return { applied: true, user }
}

export async function listPending(pool, delayMs) {
  const { rows } = await pool.query(`
    SELECT id, op, user_id, payload, updated_at
    FROM outbox
    WHERE sent_at IS NULL
      AND created_at <= clock_timestamp() - make_interval(secs => $1)
    ORDER BY id
    LIMIT 20
  `, [delayMs / 1000])
  return rows
}

export async function markSent(pool, id) {
  await pool.query(
    'UPDATE outbox SET sent_at = clock_timestamp() WHERE id = $1 AND sent_at IS NULL',
    [id],
  )
}

async function stampAndEnqueue(client, id, site, op) {
  const updatedAt = await clock(client)
  await client.query(
    'UPDATE users SET origin_site = $1, updated_at = $2 WHERE id = $3',
    [site, updatedAt, id],
  )
  await client.query('DELETE FROM user_deletes WHERE user_id = $1', [id])
  const user = await getUserById(client, id)
  await enqueue(client, op, id, user, updatedAt)
  return user
}

async function clock(client) {
  const stamped = await client.query('SELECT clock_timestamp() AS updated_at')
  return stamped.rows[0].updated_at
}

async function writeTombstone(client, userId, updatedAt, site) {
  await client.query(`
    INSERT INTO user_deletes (user_id, updated_at, origin_site)
    VALUES ($1, $2, $3)
    ON CONFLICT (user_id) DO UPDATE
    SET updated_at = EXCLUDED.updated_at, origin_site = EXCLUDED.origin_site
  `, [userId, updatedAt, site])
}

// Same transaction as the user change. The sync process is what makes the
// other site's primary catch up, so this row is not a second system of record.
async function enqueue(client, op, userId, payload, updatedAt) {
  await client.query(`
    INSERT INTO outbox (op, user_id, payload, updated_at)
    VALUES ($1, $2, $3, $4)
  `, [op, userId, payload, updatedAt])
}

async function insertAddress(client, userId, address) {
  await client.query(`
    INSERT INTO addresses (user_id, street_address, city, state, postal_code)
    VALUES ($1, $2, $3, $4, $5)
  `, [userId, address.streetAddress, address.city, address.state, address.postalCode])
}

async function replacePhones(client, userId, phoneNumbers) {
  await client.query('DELETE FROM phone_numbers WHERE user_id = $1', [userId])
  for (const number of phoneNumbers) {
    await client.query(
      'INSERT INTO phone_numbers (user_id, number) VALUES ($1, $2)',
      [userId, number],
    )
  }
}

async function rollback(client) {
  try {
    await client.query('ROLLBACK')
  } catch {
    // The connection is already closed. The caller still reports the original error.
  }
}

async function phonesByUser(pool, userId) {
  const { rows } = userId === undefined
    ? await pool.query('SELECT user_id, number FROM phone_numbers ORDER BY id')
    : await pool.query(
      'SELECT user_id, number FROM phone_numbers WHERE user_id = $1 ORDER BY id',
      [userId],
    )
  const grouped = new Map()
  for (const row of rows) {
    const list = grouped.get(row.user_id) ?? []
    list.push(row.number)
    grouped.set(row.user_id, list)
  }
  return grouped
}

function toUser(row, phoneNumbers) {
  const updatedAt = row.updated_at instanceof Date
    ? row.updated_at.toISOString()
    : row.updated_at
  let photo = null
  if (row.photo_status && row.photo_ext) {
    const paths = photoPaths(row.id, row.photo_ext)
    photo = {
      status: row.photo_status,
      ext: row.photo_ext,
      originalPath: paths.originalPath,
      resizedPath: row.photo_status === 'ready' ? paths.resizedPath : null,
    }
  }
  return {
    id: row.id,
    firstName: row.first_name,
    lastName: row.last_name,
    address: {
      streetAddress: row.street_address,
      city: row.city,
      state: row.state,
      postalCode: row.postal_code,
    },
    phoneNumbers,
    photo,
    originSite: row.origin_site,
    updatedAt,
  }
}
