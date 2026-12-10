import pg from 'pg'

const { Pool } = pg

const userSelect = `
  SELECT
    u.id,
    u.first_name,
    u.last_name,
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
    console.error(`postgres ${role} pool error: ${err.message}`)
  })
  return pool
}

export async function openDatabase(connectionString, role) {
  const pool = openPool(connectionString, role)
  const started = Date.now()
  let lastError

  while (Date.now() - started < 30_000) {
    try {
      const { rows } = await pool.query('SELECT COUNT(*)::int AS count FROM users')
      console.log(`connected to ${role} (${rows[0].count} users)`)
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
    console.error(`replica read failed (${err.message}); using primary`)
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

export async function createUser(pool, input) {
  const client = await pool.connect()
  let id
  try {
    await client.query('BEGIN')
    await client.query('SELECT pg_advisory_xact_lock($1)', [7421])
    const inserted = await client.query(`
      INSERT INTO users (id, first_name, last_name)
      SELECT COALESCE(MAX(id), 0) + 1, $1, $2 FROM users
      RETURNING id
    `, [input.firstName, input.lastName])
    id = inserted.rows[0].id
    await insertAddress(client, id, input.address)
    await replacePhones(client, id, input.phoneNumbers)
    await client.query('COMMIT')
  } catch (err) {
    await rollback(client)
    throw err
  } finally {
    client.release()
  }
  return getUserById(pool, id)
}

export async function updateUser(pool, id, input) {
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
    await client.query('COMMIT')
  } catch (err) {
    await rollback(client)
    throw err
  } finally {
    client.release()
  }
  return getUserById(pool, id)
}

export async function deleteUser(pool, id) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('DELETE FROM phone_numbers WHERE user_id = $1', [id])
    await client.query('DELETE FROM addresses WHERE user_id = $1', [id])
    const deleted = await client.query('DELETE FROM users WHERE id = $1', [id])
    await client.query('COMMIT')
    return deleted.rowCount > 0
  } catch (err) {
    await rollback(client)
    throw err
  } finally {
    client.release()
  }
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
  }
}
