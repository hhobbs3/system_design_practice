import { useEffect, useState } from 'react'
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom'
import UserList from './pages/UserList.jsx'
import UserProfile from './pages/UserProfile.jsx'

function formatMb(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function ServerCap() {
  const [health, setHealth] = useState(undefined)
  const [error, setError] = useState(null)

  useEffect(() => {
    let cancelled = false
    fetch('/health')
      .then((response) => {
        if (!response.ok) throw new Error(`The server returned ${response.status}`)
        return response.json()
      })
      .then((body) => {
        if (!cancelled) setHealth(body)
      })
      .catch((err) => {
        if (!cancelled) setError(err.message)
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (error) return <p className="status">Health check failed. {error}</p>
  if (!health) return <p className="status">Reading this server…</p>

  const limit = health.memory?.limitBytes

  return (
    <ul className="cap">
      <li>
        <span>Server</span>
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
            <p className="kicker">One web server</p>
            <h1>
              <Link to="/">Directory</Link>
            </h1>
          </div>
          <p className="kicker">Scale up</p>
        </header>
        <p className="lede">
          Compose caps this one container’s CPU and memory. A higher cap is a bigger box. The site still stops when that box stops.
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
