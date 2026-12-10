// The origin is the object store. Callers send the bytes. They do not share
// a disk with the origin container.
export class OriginStoreError extends Error {
  constructor(message) {
    super(message)
    this.name = 'OriginStoreError'
  }
}

export class OriginObjectMissing extends OriginStoreError {
  constructor(message) {
    super(message)
    this.name = 'OriginObjectMissing'
  }
}

function originBase() {
  return (process.env.ORIGIN_URL || '').replace(/\/$/, '')
}

async function originFetch(pathname, options) {
  const base = originBase()
  if (!base) throw new OriginStoreError('ORIGIN_URL is required')
  try {
    return await fetch(`${base}${pathname}`, {
      ...options,
      signal: AbortSignal.timeout(5000),
    })
  } catch (err) {
    throw new OriginStoreError(err.message)
  }
}

export async function putOrigin(pathname, body, contentType) {
  const token = process.env.ORIGIN_TOKEN
  if (!token) throw new OriginStoreError('ORIGIN_TOKEN is required')
  const response = await originFetch(pathname, {
    method: 'PUT',
    headers: {
      'Content-Type': contentType,
      'X-Origin-Token': token,
    },
    body,
  })
  if (!response.ok) {
    throw new OriginStoreError(`origin returned ${response.status} for PUT ${pathname}`)
  }
}

export async function getOrigin(pathname) {
  const response = await originFetch(pathname, { method: 'GET' })
  if (response.status === 404) throw new OriginObjectMissing(`origin has no ${pathname}`)
  if (!response.ok) {
    throw new OriginStoreError(`origin returned ${response.status} for GET ${pathname}`)
  }
  return Buffer.from(await response.arrayBuffer())
}
