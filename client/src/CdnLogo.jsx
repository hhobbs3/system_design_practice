import { useEffect, useState } from 'react'

function assetBase() {
  if (typeof window !== 'undefined' && window.__ASSET_BASE__) return window.__ASSET_BASE__
  return ''
}

function assetTier() {
  if (typeof window !== 'undefined' && window.__ASSET_TIER__) return window.__ASSET_TIER__
  return 'web'
}

export default function CdnLogo() {
  const base = assetBase()
  const tier = assetTier()
  const [version, setVersion] = useState(1)
  const [reload, setReload] = useState(0)
  const [status, setStatus] = useState(null)
  const [cacheControl, setCacheControl] = useState(null)
  const [src, setSrc] = useState(null)
  const [error, setError] = useState(null)
  const [phase, setPhase] = useState('loading')

  const parsed = Number(version)
  const versionOk = Number.isInteger(parsed) && parsed > 0
  const path = versionOk ? `/images/logo.png?v=${parsed}` : null
  const url = path == null ? null : `${base}${path}`

  useEffect(() => {
    if (!url) return undefined
    let cancelled = false
    let objectUrl = null
    setError(null)
    setStatus(null)
    setCacheControl(null)
    setPhase('loading')

    fetch(url, { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error(`The logo request returned ${response.status}`)
        const blob = await response.blob()
        objectUrl = URL.createObjectURL(blob)
        if (cancelled) {
          URL.revokeObjectURL(objectUrl)
          return
        }
        setStatus(response.headers.get('X-Cache-Status'))
        setCacheControl(response.headers.get('Cache-Control'))
        setPhase('ready')
        setSrc((current) => {
          if (current) URL.revokeObjectURL(current)
          return objectUrl
        })
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err.message)
          setPhase('error')
        }
      })

    return () => {
      cancelled = true
    }
  }, [url, reload])

  useEffect(() => {
    return () => {
      if (src) URL.revokeObjectURL(src)
    }
  }, [src])

  const host = base || 'this server'
  const cacheLabel = phase === 'loading' ? '…' : phase === 'error' ? 'failed' : status || 'none'

  return (
    <section className="cdn">
      <div className="mark">
        {src ? <img src={src} alt="Directory logo" /> : <div className="mark-empty" />}
      </div>
      <div>
        <ul className="cap">
          <li>
            <span>File host</span>
            {tier === 'edge' ? 'edge' : tier === 'origin' ? 'origin' : 'web'}
          </li>
          <li>
            <span>X-Cache-Status</span>
            {cacheLabel}
          </li>
          <li>
            <span>Cache-Control</span>
            {cacheControl || '…'}
          </li>
        </ul>
        {error && <p className="status">{error}</p>}
        <p className="source url">{url ? `${host}${path}` : 'Version has to be a positive integer.'}</p>
        <div className="controls">
          <label>
            Version
            <input
              type="number"
              min="1"
              step="1"
              value={version}
              onChange={(event) => setVersion(event.target.value)}
            />
          </label>
          <button type="button" onClick={() => setReload((n) => n + 1)} disabled={!versionOk}>
            Load again
          </button>
        </div>
        <p className="source">
          {tier === 'edge'
            ? 'The browser asks the edge on every load of this logo. The first GET for a version is a miss. The next one is a hit until the edge copy expires. A new version is a different object.'
            : 'This file came from the origin. The edge is not in front of the response, so there is no X-Cache-Status. Start the edge and reload to use it again.'}
        </p>
      </div>
    </section>
  )
}
