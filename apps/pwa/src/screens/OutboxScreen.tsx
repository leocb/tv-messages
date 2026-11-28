import { useCallback, useEffect, useState } from 'react'
import type { StoredPairing } from '../lib/session'
import type { OutboxMessage } from '../lib/relay'
import { Relay } from '../lib/relay'
import { formatBytes, formatRelative } from '../lib/format'
import { describeError } from '../lib/errors'

interface Props {
  pairing: StoredPairing
  onError: (message: string) => void
}

const STAGE_LABEL: Record<OutboxMessage['stage'], string> = {
  stored: 'Queued',
  fetched: 'On TV',
  displayed: 'Shown',
  played: 'Played',
}

const STAGE_TONE: Record<OutboxMessage['stage'], string> = {
  stored: 'waiting',
  fetched: 'waiting',
  displayed: 'ok',
  played: 'ok',
}

export function OutboxScreen({ pairing, onError }: Props) {
  const [messages, setMessages] = useState<OutboxMessage[]>([])
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    try {
      const relay = new Relay(pairing.relay, pairing.token)
      const result = await relay.outbox()
      setMessages(result.messages)
    } catch (error) {
      onError(describeError(error))
    } finally {
      setLoading(false)
    }
  }, [pairing, onError])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(), 5000)
    return () => window.clearInterval(timer)
  }, [load])

  return (
    <section className="panel">
      <h2>Sent</h2>
      {loading ? <p className="muted">Loading…</p> : null}
      {!loading && messages.length === 0 ? (
        <p className="muted">Nothing sent yet.</p>
      ) : (
        <ul className="outbox">
          {messages.map((message) => (
            <li key={message.id}>
              <div className="outbox-main">
                <span className={message.urgency === 'interrupt' ? 'tag armed' : 'tag'}>
                  {message.urgency === 'interrupt' ? 'Interrupt' : 'Normal'}
                </span>
                <span className="muted small">
                  {formatRelative(message.created_at)} · {formatBytes(message.byte_size)} ·{' '}
                  {message.frames} frame{message.frames === 1 ? '' : 's'}
                </span>
              </div>
              <span className={`pill ${STAGE_TONE[message.stage]}`}>{STAGE_LABEL[message.stage]}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}