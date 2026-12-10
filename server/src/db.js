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

export async function openDatabase(connectionString) {
  const pool = new Pool({ connectionString })
  const started = Date.now()
  let lastError

  while (Date.now() - started < 30_000) {
    try {
      const { rows } = await pool.query('SELECT COUNT(*)::int AS count FROM users')
      console.log(`connected to PostgreSQL (${rows[0].count} users)`)
      return pool
    } catch (err) {
      lastError = err
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }

  await pool.end()
  throw lastError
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
