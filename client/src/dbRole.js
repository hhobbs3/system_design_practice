export function readSource(role, fallback) {
  if (!role) return null
  if (fallback) return 'X-Db-Role: primary, because the replica is unavailable'
  return `X-Db-Role: ${role}`
}
