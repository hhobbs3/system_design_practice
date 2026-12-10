import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { getUsers } from '../api.js'

export default function UserList() {
  const [users, setUsers] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    document.title = 'Directory'
    let cancelled = false
    getUsers()
      .then((rows) => {
        if (!cancelled) setUsers(rows)
      })
      .catch((err) => {
        if (!cancelled) setError(err.message)
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (error) return <p className="status" role="alert">{error}</p>
  if (!users) return <p className="status">Loading users…</p>
  if (users.length === 0) return <p className="status">The database has no users.</p>

  return (
    <ul className="directory">
      {users.map((user) => (
        <li key={user.id}>
          <Link to={`/users/${user.id}`}>
            <span className="name">{user.firstName} {user.lastName}</span>
            <span className="meta">
              <span className="id">#{user.id}</span>
              {user.address.city}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  )
}
