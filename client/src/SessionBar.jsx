import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { getSession, signIn as signInRequest, signOut as signOutRequest } from './api.js'

const SessionContext = createContext(null)

export function SessionProvider({ children }) {
  const location = useLocation()
  const [session, setSession] = useState(undefined)
  const [error, setError] = useState(null)
  const requestId = useRef(0)

  async function refresh() {
    const id = ++requestId.current
    try {
      const next = await getSession()
      if (id !== requestId.current) return
      setSession(next)
      setError(null)
    } catch (err) {
      if (id !== requestId.current) return
      setError(err.message)
    }
  }

  useEffect(() => {
    refresh()
  }, [location.key])

  async function signIn(userId) {
    const id = ++requestId.current
    const next = await signInRequest(userId)
    if (id === requestId.current) {
      setSession(next)
      setError(null)
    }
    return next
  }

  async function signOut() {
    const id = ++requestId.current
    await signOutRequest()
    if (id !== requestId.current) return
    await refresh()
  }

  return (
    <SessionContext.Provider value={{ session, error, signIn, signOut }}>
      {children}
    </SessionContext.Provider>
  )
}

export function useSession() {
  const value = useContext(SessionContext)
  if (!value) throw new Error('SessionProvider is missing')
  return value
}

function storeLabel(store) {
  if (store === 'redis') return 'redis'
  if (store === 'memory') return 'memory'
  return store
}

export default function SessionBar() {
  const { session, error, signOut } = useSession()
  const [pending, setPending] = useState(false)
  const [signOutError, setSignOutError] = useState(null)

  async function out() {
    setPending(true)
    setSignOutError(null)
    try {
      await signOut()
    } catch (err) {
      setSignOutError(err.message)
    } finally {
      setPending(false)
    }
  }

  if (error) {
    const detail = error === 'Session store is unavailable'
      ? ' The session lives in Redis. Profile reads still come from PostgreSQL when Redis is stopped.'
      : ''
    return <p className="status" role="alert">{error}.{detail && detail}</p>
  }
  if (!session) return <p className="status">Reading the session…</p>

  if (!session.signedIn) {
    return (
      <p className="source session-note">
        Not signed in. Session store: {storeLabel(session.store)}.
      </p>
    )
  }

  const sameServer = session.server && session.server === session.createdBy
  const where = session.store === 'memory'
    ? `${session.server} is holding this session in its own process.`
    : sameServer
      ? `${session.server} created this session and handled this request.`
      : `${session.server} read a session created by ${session.createdBy}.`

  return (
    <section className="session">
      <ul className="cap">
        <li>
          <span>Signed in</span>
          <Link to={`/users/${session.userId}`}>user {session.userId}</Link>
        </li>
        <li>
          <span>Created by</span>
          {session.createdBy}
        </li>
        <li>
          <span>This request</span>
          {session.server}
        </li>
        <li>
          <span>Store</span>
          {storeLabel(session.store)}
        </li>
      </ul>
      <p className="source">{where}</p>
      {signOutError && <p className="status" role="alert">{signOutError}</p>}
      <div className="actions">
        <button type="button" onClick={out} disabled={pending}>Sign out</button>
      </div>
    </section>
  )
}
