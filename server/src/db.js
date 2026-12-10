import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'

const seedUsers = [
  {
    id: 7,
    firstName: 'Mina',
    lastName: 'Cho',
    address: {
      streetAddress: '88 Pine Street',
      city: 'Seattle',
      state: 'WA',
      postalCode: 98101,
    },
    phoneNumbers: ['206 555-0144'],
  },
  {
    id: 3,
    firstName: 'Ada',
    lastName: 'Okonkwo',
    address: {
      streetAddress: '410 W Lake Street',
      city: 'Chicago',
      state: 'IL',
      postalCode: 60601,
    },
    phoneNumbers: ['312 555-0190'],
  },
  {
    id: 18,
    firstName: 'Luis',
    lastName: 'Ortega',
    address: {
      streetAddress: '1200 S Congress Ave',
      city: 'Austin',
      state: 'TX',
      postalCode: 78704,
    },
    phoneNumbers: ['512 555-0172', '512 555-0118'],
  },
  {
    id: 24,
    firstName: 'Priya',
    lastName: 'Raman',
    address: {
      streetAddress: '55 N 1st Street',
      city: 'San Jose',
      state: 'CA',
      postalCode: 95113,
    },
    phoneNumbers: ['408 555-0166'],
  },
  {
    id: 12,
    firstName: 'John',
    lastName: 'Smith',
    address: {
      streetAddress: '21 2nd Street',
      city: 'New York',
      state: 'NY',
      postalCode: 10021,
    },
    phoneNumbers: ['212 555-1234', '646 555-4567'],
  },
]

export function openDatabase(databasePath) {
  fs.mkdirSync(path.dirname(databasePath), { recursive: true })
  const db = new Database(databasePath)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS addresses (
      user_id INTEGER PRIMARY KEY REFERENCES users(id),
      street_address TEXT NOT NULL,
      city TEXT NOT NULL,
      state TEXT NOT NULL,
      postal_code INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS phone_numbers (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      number TEXT NOT NULL
    );
  `)

  const seeded = seed(db)
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM users').get()
  console.log(
    seeded
      ? `seeded ${count} users into ${databasePath}`
      : `opened ${databasePath} (${count} users)`,
  )
  return db
}

function seed(db) {
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM users').get()
  if (count > 0) return false

  const insertUser = db.prepare(
    'INSERT INTO users (id, first_name, last_name) VALUES (?, ?, ?)',
  )
  const insertAddress = db.prepare(`
    INSERT INTO addresses (user_id, street_address, city, state, postal_code)
    VALUES (?, ?, ?, ?, ?)
  `)
  const insertPhone = db.prepare(
    'INSERT INTO phone_numbers (user_id, number) VALUES (?, ?)',
  )

  const writeSeed = db.transaction((users) => {
    for (const user of users) {
      insertUser.run(user.id, user.firstName, user.lastName)
      insertAddress.run(
        user.id,
        user.address.streetAddress,
        user.address.city,
        user.address.state,
        user.address.postalCode,
      )
      for (const phone of user.phoneNumbers) insertPhone.run(user.id, phone)
    }
  })

  writeSeed(seedUsers)
  return true
}

export function getUsers(db) {
  const rows = db.prepare(`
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
    ORDER BY u.last_name, u.first_name
  `).all()
  const phones = phonesByUser(db)
  return rows.map((row) => toUser(row, phones.get(row.id) ?? []))
}

export function getUserById(db, id) {
  const row = db.prepare(`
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
    WHERE u.id = ?
  `).get(id)
  if (!row) return null
  const phones = phonesByUser(db, id)
  return toUser(row, phones.get(id) ?? [])
}

function phonesByUser(db, userId) {
  const statement = userId === undefined
    ? db.prepare('SELECT user_id, number FROM phone_numbers ORDER BY id')
    : db.prepare('SELECT user_id, number FROM phone_numbers WHERE user_id = ? ORDER BY id')
  const rows = userId === undefined ? statement.all() : statement.all(userId)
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
