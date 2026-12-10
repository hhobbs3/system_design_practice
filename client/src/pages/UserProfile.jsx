import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { deleteUser, getUser, updateUser } from '../api.js'
import { readSource } from '../dbRole.js'
import { useSession } from '../SessionBar.jsx'
import UserForm from './UserForm.jsx'

function sameUser(left, right) {
  if (!left || !right) return false
  return JSON.stringify(left) === JSON.stringify(right)
}

async function readUntilCaughtUp(id, written) {
  let last = null
  for (let attempt = 0; attempt < 8; attempt += 1) {
    last = await getUser(id, { bypassCache: true })
    if (last.fallback || sameUser(last.user, written)) break
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  return getUser(id)
}

export default function UserProfile() {
  const { id } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const [user, setUser] = useState(undefined)
  const [source, setSource] = useState(null)
  const [error, setError] = useState(null)
  const [editing, setEditing] = useState(false)
  const [notice, setNotice] = useState(null)
  const [signingIn, setSigningIn] = useState(false)
  const { session, signIn } = useSession()
  const signedInHere = Boolean(session?.signedIn && Number(session.userId) === Number(user?.id))

  useEffect(() => {
    let cancelled = false
    setUser(undefined)
    setError(null)
    setEditing(false)
    setNotice(null)
    setSource(null)
    const written = location.state?.justWritten
    const load = written && String(written.id) === id
      ? readUntilCaughtUp(id, written)
      : getUser(id)
    load
      .then((read) => {
        if (cancelled) return
        setUser(read.user)
        setSource(readSource(read.role, read.fallback, read.cache))
        document.title = read.user ? `${read.user.firstName} ${read.user.lastName}` : 'Directory'
      })
      .catch((err) => {
        if (!cancelled) setError(err.message)
      })
    return () => {
      cancelled = true
    }
  }, [id, location.state])

  async function save(input) {
    const saved = await updateUser(id, input)
    const read = await readUntilCaughtUp(id, saved)
    setUser(read.user)
    setSource(readSource(read.role, read.fallback, read.cache))
    setEditing(false)
    setNotice(
      read.cache === 'HIT'
        ? 'Saved on the primary. This reload was served from Redis.'
        : 'Saved on the primary. The cached profile was removed, and this reload was a miss.',
    )
    document.title = read.user ? `${read.user.firstName} ${read.user.lastName}` : 'Directory'
  }

  async function remove() {
    await deleteUser(id)
    navigate('/')
  }

  async function enter() {
    setSigningIn(true)
    setNotice(null)
    try {
      const next = await signIn(user.id)
      setNotice(`Signed in on ${next.createdBy}. The session is in ${next.store}.`)
    } catch (err) {
      setNotice(err.message)
    } finally {
      setSigningIn(false)
    }
  }

  if (error) return <p className="status" role="alert">{error}</p>
  if (user === undefined) return <p className="status">Loading profile…</p>
  if (user === null) {
    return (
      <>
        <p className="back">
          <Link to="/">All users</Link>
        </p>
        <p className="status">No user with id {id}.</p>
      </>
    )
  }

  return (
    <article>
      <p className="back">
        <Link to="/">All users</Link>
      </p>
      <h2 className="name">{user.firstName} {user.lastName}</h2>
      {(user.originSite === 'east' || user.originSite === 'west') && (
        <p className="source">Written on {user.originSite}.</p>
      )}
      {source && <p className="source">{source}</p>}
      {notice && <p className="status">{notice}</p>}
      {editing ? (
        <UserForm
          user={user}
          submitLabel="Save"
          onSubmit={save}
          onCancel={() => setEditing(false)}
          onDelete={remove}
        />
      ) : (
        <>
          <dl>
            <dt>Id</dt>
            <dd>{user.id}</dd>
            <dt>Address</dt>
            <dd>
              {user.address.streetAddress}
              <br />
              {user.address.city}, {user.address.state} {user.address.postalCode}
            </dd>
            <dt>Phones</dt>
            <dd>
              {user.phoneNumbers.length === 0 ? (
                <span className="meta">None</span>
              ) : (
                <ul className="phones">
                  {user.phoneNumbers.map((phone, index) => (
                    <li key={`${phone}-${index}`}>{phone}</li>
                  ))}
                </ul>
              )}
            </dd>
          </dl>
          <div className="actions">
            <button type="button" onClick={() => { setEditing(true); setNotice(null) }}>
              Edit profile
            </button>
            {!signedInHere && (
              <button type="button" onClick={enter} disabled={signingIn}>
                {session?.signedIn ? 'Sign in as this user' : 'Sign in'}
              </button>
            )}
          </div>
        </>
      )}
      <h3>API response</h3>
      <pre>{JSON.stringify(user, null, 2)}</pre>
    </article>
  )
}
