import client from 'prom-client'
import { countSessions } from './sessions.js'

// Prometheus scrapes GET /metrics on this process. The counters are this
// process only. directory_sessions is the whole site store, so web1 and web2
// report the same number and the dashboard takes the max for the site.
export function openMetrics({ sessions, site, serverName }) {
  const register = new client.Registry()
  register.setDefaultLabels({ site, server: serverName })
  client.collectDefaultMetrics({ register })

  const httpRequests = new client.Counter({
    name: 'directory_http_requests_total',
    help: 'Pages and API calls handled by this process',
    labelNames: ['method', 'status'],
    registers: [register],
  })

  const httpDuration = new client.Histogram({
    name: 'directory_http_request_duration_seconds',
    help: 'Latency of pages and API calls handled by this process',
    labelNames: ['method'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [register],
  })

  const cacheLookups = new client.Counter({
    name: 'directory_cache_lookups_total',
    help: 'Profile cache lookups. A bypassed read is not a lookup',
    labelNames: ['result'],
    registers: [register],
  })

  new client.Gauge({
    name: 'directory_sessions',
    help: 'Signed-in sessions in this site session store',
    labelNames: ['store'],
    registers: [register],
    async collect() {
      const count = await countSessions(sessions)
      if (count == null) return
      this.set({ store: sessions.store }, count)
    },
  })

  return { register, httpRequests, httpDuration, cacheLookups }
}
