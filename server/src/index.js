import path from 'node:path'
import express from 'express'
import { getUserById, getUsers, openDatabase } from './db.js'

const port = Number(process.env.PORT || 8080)
const staticDir = process.env.STATIC_DIR || path.join(import.meta.dirname, '../public')
const databasePath = process.env.DATABASE_PATH || path.join(import.meta.dirname, '../data/app.db')

const db = openDatabase(databasePath)
const app = express()
app.set('json spaces', 2)

app.get('/api/users', (_req, res) => {
  res.json(getUsers(db))
})

app.get('/api/users/:id', (req, res) => {
  if (!/^\d+$/.test(req.params.id)) {
    res.status(400).json({ error: 'User id must be a number' })
    return
  }
  const user = getUserById(db, Number(req.params.id))
  if (!user) {
    res.status(404).json({ error: 'User not found' })
    return
  }
  res.json(user)
})

app.use(express.static(staticDir))

app.use((req, res) => {
  if (req.path.startsWith('/api')) {
    res.status(404).json({ error: 'Not found' })
    return
  }
  res.sendFile(path.join(staticDir, 'index.html'))
})

const server = app.listen(port, '0.0.0.0', () => {
  console.log(`single server listening on ${port}`)
})

function shutdown() {
  server.close(() => {
    db.close()
    process.exit(0)
  })
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
