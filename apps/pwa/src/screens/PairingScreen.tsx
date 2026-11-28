import { useCallback, useEffect, useRef, useState } from 'react'
import { b64u, deriveAuthKey, pairingCode, sha256Hex, unb64u } from '../protocol'
import type { StoredIdentity, StoredPairing } from '../lib/session'
import { saveIdentityName } from '../lib/session'
import { Relay, RelayError } from '../lib/relay'
import { parsePairPayload, type PairPayload } from '../lib/pair-payload'
import { QrScanner } from '../components/QrScanner'
import { describeError } from '../lib/errors'

interface Props {
  identity: StoredIdentity
  onPaired: (pairing: StoredPairing) => void
  onError: (message: string) => void
}

type Phase = 'idle' | 'joined'

export function PairingScreen({ identity, onPaired, onError }: Props) {
  const [name, setName] = useState(identity.name)
  const [phase, setPhase] = useState<Phase>('idle')
  const [payload, setPayload] = useState<PairPayload | null>(null)
  const [code, setCode] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [pasted, setPasted] = useState('')
  const [busy, setBusy] = useState(false)

  const tokenRef = useRef<string>('')
  const deviceIdRef = useRef<string>('')
  const identityRef = useRef(identity)
  identityRef.current = identity

  const begin = useCallback(
    async (raw: string) => {
      setBusy(true)
      try {
        const parsed = parsePairPayload(raw)
        const token = b64u(crypto.getRandomValues(new Uint8Array(32)))
        const deviceId = crypto.randomUUID()
        tokenRef.current = token
        deviceIdRef.current = deviceId

        const relay = new Relay(parsed.relay)
        await relay.join(parsed.room, {
          id: deviceId,
          name: name.trim() || 'Phone',
          pub_key: identityRef.current.publicKey,
          token_hash: await sha256Hex(new TextEncoder().encode(token)),
        })

        const derived = await pairingCode({
          tvId: parsed.tvId,
          tvPublic: unb64u(parsed.tvPublic),
          phoneId: deviceId,
          phonePublic: unb64u(identityRef.current.publicKey),
          room: parsed.room,
        })

        setPayload(parsed)
        setCode(derived)
        setPhase('joined')
      } catch (error) {
        onError(describeError(error))
      } finally {
        setBusy(false)
      }
    },
    [name, onError],
  )

  // Poll while the TV screen is waiting for a remote press. This must keep
  // running after the phone confirms the code — approval is what ends it.
  useEffect(() => {
    if (!payload) return
    let cancelled = false

    const poll = async () => {
      try {
        const relay = new Relay(payload.relay)
        const room = await relay.roomStatus(payload.room)
        if (cancelled) return
        if (room.status === 'approved') {
          const authKey = await deriveAuthKey(identity.privateJwk, unb64u(payload.tvPublic))
          await saveIdentityName(name.trim() || 'Phone')
          onPaired({
            deviceId: deviceIdRef.current,
            tvId: payload.tvId,
            tvName: payload.tvName,
            tvPublic: payload.tvPublic,
            token: tokenRef.current,
            authKey: b64u(authKey),
            relay: payload.relay,
            pairedAt: Date.now(),
          })
        }
        if (room.status === 'cancelled') {
          onError('Pairing was cancelled on the TV')
          setPhase('idle')
        }
      } catch (error) {
        // A 404 means the room is gone: stop polling and let the person retry.
        if (error instanceof RelayError && error.status === 404) {
          onError('That code has expired. Scan a new one on the TV.')
          setPhase('idle')
          setPayload(null)
        }
      }
    }

    void poll()
    const timer = window.setInterval(() => void poll(), 1500)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [payload, identity, name, onPaired, onError])

  const confirm = useCallback(async () => {
    if (!payload) return
    setBusy(true)
    try {
      await new Relay(payload.relay).confirm(payload.room, deviceIdRef.current)
      setConfirmed(true)
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Could not confirm the code')
    } finally {
      setBusy(false)
    }
  }, [payload, onError])

  if (phase === 'joined' && payload) {
    return (
      <section className="panel pairing-code">
        <h2>{confirmed ? 'Waiting for the TV' : 'Do these match?'}</h2>
        <p className="lede">
          {confirmed
            ? 'Press Confirm on the TV with the remote to finish pairing.'
            : `The TV should show the same six digits.`}
        </p>
        <output className="code">{code}</output>
        <p className="muted small">{payload.tvName}</p>
        {!confirmed ? (
          <div className="row-actions">
            <button type="button" className="ghost" onClick={() => setPhase('idle')} disabled={busy}>
              They differ
            </button>
            <button type="button" className="primary" onClick={() => void confirm()} disabled={busy}>
              They match
            </button>
          </div>
        ) : (
          <div className="waiting-line">
            <span className="spinner" aria-hidden="true" />
            Waiting for confirmation on the TV…
          </div>
        )}
        <p className="muted small">This code expires in five minutes.</p>
      </section>
    )
  }

  return (
    <section className="panel">
      <h2>Pair with your TV</h2>
      <p className="lede">
        Open TV Messages on the TV and scan the code on its screen. The TV will ask you to
        confirm with the remote.
      </p>

      <label className="field">
        <span>Your name</span>
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={40}
          placeholder="Leo"
          autoComplete="given-name"
        />
      </label>

      <QrScanner
        onResult={(text) => void begin(text)}
        onError={onError}
      />

      <details className="manual">
        <summary>Paste a pairing code instead</summary>
        <textarea
          value={pasted}
          onChange={(event) => setPasted(event.target.value)}
          rows={3}
          spellCheck={false}
          placeholder="tvmsg://pair?v=1&id=…"
        />
        <button
          type="button"
          className="ghost wide"
          disabled={busy || pasted.trim().length < 10}
          onClick={() => void begin(pasted)}
        >
          Pair with this code
        </button>
      </details>

    </section>
  )
}