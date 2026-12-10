export function readSource(role, fallback, cache) {
  if (cache === 'HIT') return 'X-Cache: HIT. Served from Redis.'
  const db = !role
    ? null
    : fallback
      ? 'X-Db-Role: primary, because the replica is unavailable'
      : `X-Db-Role: ${role}`
  if (cache === 'MISS' && db) return `X-Cache: MISS. ${db}`
  if (cache === 'MISS') return 'X-Cache: MISS'
  return db
}
