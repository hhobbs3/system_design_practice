import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { getUser } from '../api.js'

export default function UserProfile() {
  const { id } = useParams()
  const [user, setUser] = useState(undefined)
  const [error, setError] = useState(null)

  useEffect(() => {
    let cancelled = false
    setUser(undefined)
    setError(null)
    getUser(id)
      .then((row) => {
        if (cancelled) return
        setUser(row)
        document.title = row ? `${row.firstName} ${row.lastName}` : 'Directory'
      })
      .catch((err) => {
        if (!cancelled) setError(err.message)
      })
    return () => {
      cancelled = true
    }
  }, [id])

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
          <ul className="phones">
            {user.phoneNumbers.map((phone) => (
              <li key={phone}>{phone}</li>
            ))}
          </ul>
        </dd>
      </dl>
      <h3>API response</h3>
      <pre>{JSON.stringify(user, null, 2)}</pre>
    </article>
  )
}
