async function request(path) {
  let response
  try {
    response = await fetch(path)
  } catch {
    throw new Error('The server did not respond')
  }

  if (response.status === 404) return null
  if (!response.ok) throw new Error(`The server returned ${response.status}`)
  return response.json()
}

export async function getUsers() {
  const body = await request('/api/users')
  if (!Array.isArray(body)) throw new Error('The server returned an unexpected user list')
  return body
}

export function getUser(id) {
  return request(`/api/users/${id}`)
}
