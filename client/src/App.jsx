import { useEffect, useState } from 'react'
import { BrowserRouter, Link, Route, Routes, useLocation } from 'react-router-dom'
import UserList from './pages/UserList.jsx'
import UserProfile from './pages/UserProfile.jsx'

function formatMb(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function ServerCap() {
  const location = useLocation()
  const [health, setHealth] = useState(undefined)
  const [error, setError] = useState(null)

  useEffect(() => {
    let cancelled = false
    fetch('/health')
      .then(async (response) => {
        if (!response.ok) throw new Error(`The server returned ${response.status}`)
        const body = await response.json()
        const server = response.headers.get('X-Server-Id')
        return server ? { ...body, server } : body
      })
      .then((body) => {
        if (!cancelled) {
          setHealth(body)
          setError(null)
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err.message)
      })
    return () => {
      cancelled = true
    }
  }, [location.key])

  if (error) return <p className="status">Health check failed. {error}</p>
  if (!health) return <p className="status">Reading this server…</p>

  const limit = health.memory?.limitBytes

  return (
    <ul className="cap">
      <li>
        <span>X-Server-Id</span>
        {health.server}
      </li>
      <li>
        <span>Memory</span>
        {formatMb(health.memory.rssBytes)}
        {limit ? ` of ${formatMb(limit)}` : ''}
      </li>
      {health.cpuLimit != null && (
        <li>
          <span>CPU limit</span>
          {health.cpuLimit.toFixed(2)}
        </li>
      )}
    </ul>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <div className="sheet">
        <header className="mast">
          <div>
            <p className="kicker">Cache</p>
            <h1>
              <Link to="/">Directory</Link>
            </h1>
          </div>
          <p className="kicker">Redis, 60 second TTL</p>
        </header>
        <p className="lede">
          nginx still sends each request to web1 or web2. A profile read checks Redis first. A miss loads the user from postgres-replica and stores the row for 60 seconds. A hit is served from Redis. The id below is the web server that answered this health check. A profile shows X-Cache. The user list still reads the replica and shows X-Db-Role.
        </p>
        <ServerCap />
        <Routes>
          <Route path="/" element={<UserList />} />
          <Route path="/users/:id" element={<UserProfile />} />
          <Route path="*" element={<p className="status">This page is not on the server.</p>} />
        </Routes>
      </div>
    </BrowserRouter>
  )
}
