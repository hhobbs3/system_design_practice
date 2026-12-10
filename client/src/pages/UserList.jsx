import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { createUser, getUsers } from '../api.js'
import { readSource } from '../dbRole.js'
import UserForm from './UserForm.jsx'

export default function UserList() {
  const navigate = useNavigate()
  const [users, setUsers] = useState(null)
  const [source, setSource] = useState(null)
  const [error, setError] = useState(null)
  const [adding, setAdding] = useState(false)

  useEffect(() => {
    document.title = 'Directory'
    let cancelled = false
    getUsers()
      .then((read) => {
        if (cancelled) return
        setUsers(read.users)
        setSource(readSource(read.role, read.fallback))
      })
      .catch((err) => {
        if (!cancelled) setError(err.message)
      })
    return () => {
      cancelled = true
    }
  }, [])

  async function add(input) {
    const created = await createUser(input)
    navigate(`/users/${created.id}`, { state: { justWritten: created } })
  }

  return (
    <>
      {error && <p className="status" role="alert">{error}</p>}
      {!error && users === null && <p className="status">Loading users…</p>}
      {!error && users?.length === 0 && <p className="status">The database has no users.</p>}
      {!error && users?.length > 0 && (
        <>
          {source && <p className="source">{source}</p>}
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
        </>
      )}
      {adding ? (
        <>
          <h3>New user</h3>
          <UserForm submitLabel="Create" onSubmit={add} onCancel={() => setAdding(false)} />
        </>
      ) : (
        <div className="actions">
          <button type="button" onClick={() => setAdding(true)}>Add a user</button>
        </div>
      )}
    </>
  )
}
