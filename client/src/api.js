async function request(path, options = {}) {
  let response
  try {
    response = await fetch(path, {
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
    })
  } catch {
    throw new Error('The server did not respond')
  }

  const role = response.headers.get('X-Db-Role')
  const fallback = response.headers.get('X-Db-Fallback')
  const cache = response.headers.get('X-Cache')
  if (response.status === 204) return { body: null, role, fallback, cache }

  const body = await response.json().catch(() => null)
  if (response.status === 404) return { body: null, role, fallback, cache }
  if (!response.ok) {
    const message = body && typeof body.error === 'string'
      ? body.error
      : `The server returned ${response.status}`
    throw new Error(message)
  }
  return { body, role, fallback, cache }
}

export async function getUsers() {
  const { body, role, fallback } = await request('/api/users')
  if (!Array.isArray(body)) throw new Error('The server returned an unexpected user list')
  return { users: body, role, fallback }
}

export function getUser(id, { bypassCache = false } = {}) {
  return request(`/api/users/${id}`, {
    headers: bypassCache ? { 'X-Cache-Bypass': '1' } : {},
  }).then(({ body, role, fallback, cache }) => ({
    user: body,
    role,
    fallback,
    cache,
  }))
}

export function createUser(input) {
  return request('/api/users', { method: 'POST', body: JSON.stringify(input) })
    .then(({ body }) => body)
}

export function updateUser(id, input) {
  return request(`/api/users/${id}`, { method: 'PUT', body: JSON.stringify(input) })
    .then(({ body }) => body)
}

export function deleteUser(id) {
  return request(`/api/users/${id}`, { method: 'DELETE' })
}
