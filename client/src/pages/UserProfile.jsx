import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { deleteUser, getUser, updateUser, uploadPhoto } from '../api.js'
import { readSource } from '../dbRole.js'
import { useSession } from '../SessionBar.jsx'
import UserForm from './UserForm.jsx'

function assetBase() {
  if (typeof window !== 'undefined' && window.__ASSET_BASE__) return window.__ASSET_BASE__
  return ''
}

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
  const [file, setFile] = useState(null)
  const [uploading, setUploading] = useState(false)
  const fileInput = useRef(null)
  const { session, signIn } = useSession()
  const signedInHere = Boolean(session?.signedIn && Number(session.userId) === Number(user?.id))

  useEffect(() => {
    let cancelled = false
    setUser(undefined)
    setError(null)
    setEditing(false)
    setNotice(null)
    setSource(null)
    setFile(null)
    setUploading(false)
    if (fileInput.current) fileInput.current.value = ''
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

  useEffect(() => {
    if (user?.photo?.status !== 'processing') return undefined
    let cancelled = false
    const timer = setInterval(() => {
      getUser(id)
        .then((read) => {
          if (cancelled || !read.user) return
          setUser(read.user)
          setSource(readSource(read.role, read.fallback, read.cache))
          if (read.user.photo?.status === 'ready') {
            setNotice('The worker stored the resized photo on the origin.')
          }
        })
        .catch(() => {})
    }, 1000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [id, user?.photo?.status])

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

  async function upload(event) {
    event.preventDefault()
    if (!file || uploading || user.photo?.status === 'processing') return
    if (file.type !== 'image/jpeg' && file.type !== 'image/png' && file.type !== 'image/webp') {
      setNotice('Photo must be a JPEG, PNG, or WebP.')
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      setNotice('Photo must be 5 MB or smaller.')
      return
    }
    setUploading(true)
    setNotice(null)
    try {
      const saved = await uploadPhoto(id, file)
      setUser(saved)
      setFile(null)
      if (fileInput.current) fileInput.current.value = ''
      setNotice('The original is on the origin. The resize job is in the queue.')
    } catch (err) {
      setNotice(err.message)
    } finally {
      setUploading(false)
    }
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
      <section className="photo">
        {user.photo?.status === 'ready' && (
          <>
            <img
              className="portrait"
              alt={`${user.firstName} ${user.lastName}`}
              src={`${assetBase()}${user.photo.resizedPath}?v=${encodeURIComponent(user.updatedAt)}`}
            />
            <p className="source url">
              {assetBase()}{user.photo.resizedPath}?v={encodeURIComponent(user.updatedAt)}
            </p>
          </>
        )}
        {user.photo?.status === 'processing' && (
          <p>Processing. A worker is resizing this photo.</p>
        )}
        {user.photo == null && <p className="meta">No photo yet.</p>}
        <form onSubmit={upload}>
          <input
            ref={fileInput}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            disabled={uploading || user.photo?.status === 'processing'}
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          />
          <button
            type="submit"
            disabled={!file || uploading || user.photo?.status === 'processing'}
          >
            {uploading ? 'Uploading…' : 'Upload photo'}
          </button>
        </form>
        <p className="source">JPEG, PNG, or WebP, up to 5 MB. The web server stores the original and queues the resize.</p>
      </section>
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
