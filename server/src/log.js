// One JSON object per line. Promtail ships container stdout to Loki, and a
// request line carries the request id, the server id, the status, and the latency.
export function log(level, msg, fields = {}) {
  const entry = { time: new Date().toISOString(), level, msg }
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) entry[key] = value
  }
  const line = JSON.stringify(entry)
  if (level === 'error') console.error(line)
  else console.log(line)
}
