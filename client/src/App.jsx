import { useEffect, useState } from 'react'
import { BrowserRouter, Link, Route, Routes, useLocation } from 'react-router-dom'
import CdnLogo from './CdnLogo.jsx'
import SessionBar, { SessionProvider } from './SessionBar.jsx'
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

function Frame() {
  return (
    <div className="sheet">
      <header className="mast">
        <div>
          <p className="kicker">Stateless web</p>
          <h1>
            <Link to="/">Directory</Link>
          </h1>
        </div>
        <p className="kicker">Session in Redis</p>
      </header>
      <p className="lede">
        Sign in on a profile. The browser keeps a session id, and Redis keeps the session, so a refresh can be answered by either web server and you stay signed in. The page itself still comes from the load balancer. JS, CSS, and the logo still come from the edge, and origin is the fallback when the edge is stopped. A profile read still checks Redis and shows X-Cache.
      </p>
      <SessionBar />
      <ServerCap />
      <CdnLogo />
      <Routes>
        <Route path="/" element={<UserList />} />
        <Route path="/users/:id" element={<UserProfile />} />
        <Route path="*" element={<p className="status">This page is not on the server.</p>} />
      </Routes>
    </div>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <SessionProvider>
        <Frame />
      </SessionProvider>
    </BrowserRouter>
  )
}
