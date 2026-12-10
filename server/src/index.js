import path from 'node:path'
import express from 'express'
import { getUserById, getUsers, openDatabase } from './db.js'

const port = Number(process.env.PORT || 8080)
const staticDir = process.env.STATIC_DIR || path.join(import.meta.dirname, '../public')
const databaseUrl = process.env.DATABASE_URL

if (!databaseUrl) {
  console.error('DATABASE_URL is required')
  process.exit(1)
}

const db = await openDatabase(databaseUrl)
const app = express()
app.set('json spaces', 2)

app.get('/api/users', async (_req, res, next) => {
  try {
    res.json(await getUsers(db))
  } catch (err) {
    next(err)
  }
})

app.get('/api/users/:id', async (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) {
    res.status(400).json({ error: 'User id must be a number' })
    return
  }
  try {
    const user = await getUserById(db, Number(req.params.id))
    if (!user) {
      res.status(404).json({ error: 'User not found' })
      return
    }
    res.json(user)
  } catch (err) {
    next(err)
  }
})

app.use(express.static(staticDir))

app.use((req, res) => {
  if (req.path.startsWith('/api')) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  res.sendFile(path.join(staticDir, 'index.html'))
})

app.use((err, _req, res, _next) => {
  console.error(err)
  res.status(500).json({ error: 'Database error' })
})

const server = app.listen(port, '0.0.0.0', () => {
  console.log(`web server listening on ${port}`)
})

function shutdown() {
  server.close(() => {
    db.end().finally(() => process.exit(0))
  })
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
