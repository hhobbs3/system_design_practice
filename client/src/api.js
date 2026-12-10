async function request(path, options = {}) {
  let response
  try {
    response = await fetch(path, {
      ...options,
      headers: {
        ...(options.raw || !options.body ? {} : { 'Content-Type': 'application/json' }),
        ...options.headers,
      },
    })
  } catch {
    throw new Error('The server did not respond')
  }

  const role = response.headers.get('X-Db-Role')
  const fallback = response.headers.get('X-Db-Fallback')
  const cache = response.headers.get('X-Cache')
  const server = response.headers.get('X-Server-Id')
  const session = response.headers.get('X-Session')
  const sessionStore = response.headers.get('X-Session-Store')
  const createdBy = response.headers.get('X-Session-Created-By')
  const meta = { role, fallback, cache, server, session, sessionStore, createdBy }
  if (response.status === 204) return { body: null, ...meta }

  const body = await response.json().catch(() => null)
  if (response.status === 404) return { body: null, ...meta }
  if (!response.ok) {
    const message = body && typeof body.error === 'string'
      ? body.error
      : `The server returned ${response.status}`
    throw new Error(message)
  }
  return { body, ...meta }
}

function asSession({ body, server, session, sessionStore, createdBy }) {
  return {
    signedIn: Boolean(body?.signedIn),
    userId: body?.userId ?? null,
    createdBy: createdBy || body?.createdBy || null,
    store: sessionStore || body?.store || null,
    server: server || null,
    status: session,
  }
}

export function getSession() {
  return request('/api/session').then(asSession)
}

export async function signIn(userId) {
  const result = await request('/api/session', {
    method: 'POST',
    body: JSON.stringify({ userId: Number(userId) }),
  })
  if (!result.body?.signedIn) throw new Error('User not found')
  return asSession(result)
}

export function signOut() {
  return request('/api/session', { method: 'DELETE' })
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

export function uploadPhoto(id, file) {
  return request(`/api/users/${id}/photo`, {
    method: 'POST',
    body: file,
    raw: true,
    headers: { 'Content-Type': file.type },
  }).then(({ body }) => body)
}
