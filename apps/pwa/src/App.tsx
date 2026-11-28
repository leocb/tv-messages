import { useCallback, useEffect, useState } from 'react'
import type { StoredIdentity, StoredPairing } from './lib/session'
import { clearPairing, ensureIdentity, loadPairing, savePairing } from './lib/session'
import { PairingScreen } from './screens/PairingScreen'
import { ComposerScreen } from './screens/ComposerScreen'
import { OutboxScreen } from './screens/OutboxScreen'
import './styles.css'

type Tab = 'send' | 'sent' | 'tv'

// Update safety: the pairing lives in storage, never only in component state.
export default function App() {
  const [identity, setIdentity] = useState<StoredIdentity | null>(null)
  const [pairing, setPairing] = useState<StoredPairing | null>(null)
  const [ready, setReady] = useState(false)
  const [tab, setTab] = useState<Tab>('send')
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const [stored, paired] = await Promise.all([ensureIdentity(), loadPairing()])
      if (cancelled) return
      setIdentity(stored)
      setPairing(paired ?? null)
      setReady(true)
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!error) return
    const timer = window.setTimeout(() => setError(''), 6000)
    return () => window.clearTimeout(timer)
  }, [error])

  const onPaired = useCallback(async (next: StoredPairing) => {
    // Persist first: the pairing used to live only in component state, so a
    // reload (or a deploy) silently dropped it.
    await savePairing(next)
    setPairing(next)
    setTab('send')
    // The pairing screen may have renamed the phone; pick that up so outgoing
    // messages carry the right sender name.
    setIdentity(await ensureIdentity())
  }, [])

  const unpair = useCallback(async () => {
    await clearPairing()
    setPairing(null)
  }, [])

  if (!ready || !identity) {
    return (
      <main className="shell center">
        <span className="spinner" aria-hidden="true" />
      </main>
    )
  }

  return (
    <main className="shell">
      <header className="head">
        <div className="mark" aria-hidden="true">
          <svg viewBox="0 0 32 32" width="22" height="22">
            <path
              d="M7 6h18a3 3 0 0 1 3 3v11a3 3 0 0 1-3 3H13l-5.2 3.9A.6.6 0 0 1 7 26.4V23a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3Z"
              fill="currentColor"
            />
          </svg>
        </div>
        <div className="head-text">
          <h1>{pairing ? pairing.tvName : 'TV Messages'}</h1>
          <p className="sub">
            {pairing ? `Sending as ${identity.name}` : 'Pair a TV to start.'}
          </p>
        </div>
      </header>

      {error ? (
        <div className="banner" role="alert">
          {error}
        </div>
      ) : null}

      <div className="content">
        {!pairing ? (
          <PairingScreen identity={identity} onPaired={onPaired} onError={setError} />
        ) : tab === 'send' ? (
          <ComposerScreen identity={identity} pairing={pairing} onError={setError} onSent={() => setTab('sent')} />
        ) : tab === 'sent' ? (
          <OutboxScreen pairing={pairing} onError={setError} />
        ) : (
          <section className="panel">
            <h2>This TV</h2>
            <dl>
              <div className="row">
                <dt>Name</dt>
                <dd className="value">{pairing.tvName}</dd>
              </div>
              <div className="row">
                <dt>This phone</dt>
                <dd className="value">{identity.name}</dd>
              </div>
              <div className="row">
                <dt>Paired</dt>
                <dd className="value">{new Date(pairing.pairedAt).toLocaleDateString()}</dd>
              </div>
            </dl>
            <button type="button" className="ghost wide danger" onClick={() => void unpair()}>
              Unpair this TV
            </button>
            <p className="muted small">
              You can pair again at any time by scanning the TV's code.
            </p>
          </section>
        )}
      </div>

      {pairing ? (
        <nav className="tabs" aria-label="Sections">
          <button type="button" className={tab === 'send' ? 'active' : ''} onClick={() => setTab('send')}>
            Send
          </button>
          <button type="button" className={tab === 'sent' ? 'active' : ''} onClick={() => setTab('sent')}>
            Sent
          </button>
          <button type="button" className={tab === 'tv' ? 'active' : ''} onClick={() => setTab('tv')}>
            TV
          </button>
        </nav>
      ) : null}
    </main>
  )
}