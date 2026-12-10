import { useEffect, useState } from 'react'
import { BrowserRouter, Link, Route, Routes, useLocation } from 'react-router-dom'
import CdnLogo from './CdnLogo.jsx'
import SessionBar, { SessionProvider } from './SessionBar.jsx'
import UserList from './pages/UserList.jsx'
import UserProfile from './pages/UserProfile.jsx'

function regionCookie() {
  const match = document.cookie.match(/(?:^|;\s*)region=(east|west)(?:;|$)/)
  return match?.[1] ?? 'east'
}

function selectRegion(next) {
  if (regionCookie() === next && document.cookie.includes('region=')) return
  document.cookie = `region=${next}; Path=/; Max-Age=86400; SameSite=Lax`
  window.location.reload()
}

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
        const site = response.headers.get('X-Site')
        const requested = response.headers.get('X-Region-Requested')
        const failover = response.headers.get('X-Region-Failover')
        return {
          ...body,
          ...(server ? { server } : {}),
          ...(site ? { site } : {}),
          ...(requested ? { requested } : {}),
          failover: failover === '1',
        }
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
  const requested = health.requested || regionCookie()
  const siteName = health.site || health.requested

  return (
    <>
      <ul className="cap">
        <li>
          <span>X-Site</span>
          {siteName}
        </li>
        <li>
          <span>Requested</span>
          {requested}
        </li>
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
      {health.failover && siteName && (
        <p className="status">
          {requested === 'west' ? 'West' : 'East'} did not accept this request. The router sent it to {siteName}.
        </p>
      )}
    </>
  )
}

function Frame() {
  return (
    <div className="sheet">
      <header className="mast">
        <div>
          <p className="kicker">Two sites</p>
          <h1>
            <Link to="/">Directory</Link>
          </h1>
        </div>
        <div className="region">
          <span>Region</span>
          <button type="button" aria-pressed={regionCookie() === 'east'} onClick={() => selectRegion('east')}>
            East
          </button>
          <button type="button" aria-pressed={regionCookie() === 'west'} onClick={() => selectRegion('west')}>
            West
          </button>
        </div>
      </header>
      <p className="lede">
        East and West are two copies of the site. The region control is the stand-in for geoDNS: it asks the router for that site, and the page shows which site answered. A write is stored on that site's primary, then copied to the other site after about two seconds. Sign-in stays in the site's Redis. JS, CSS, and the logo still come from the edge.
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
