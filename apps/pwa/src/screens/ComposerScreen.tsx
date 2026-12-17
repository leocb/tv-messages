import { useCallback, useEffect, useRef, useState } from 'react'
import type { StoredIdentity, StoredPairing } from '../lib/session'
import type { Draft } from '../lib/send'
import { sendMessage } from '../lib/send'
import type { PreparedImage, RecorderHandle, Recording } from '../lib/media'
import { analyseRecording, prepareImage, startRecording } from '../lib/media'
import { formatBytes, formatDuration } from '../lib/format'
import { describeError } from '../lib/errors'
import { CameraCapture } from '../components/CameraCapture'

interface Props {
  identity: StoredIdentity
  pairing: StoredPairing
  onError: (message: string) => void
  onSent: () => void
}

const MAX_TEXT = 4000
const MAX_RECORDING_MS = 5 * 60 * 1000

export function ComposerScreen({ identity, pairing, onError, onSent }: Props) {
  const [text, setText] = useState('')
  const [image, setImage] = useState<PreparedImage | null>(null)
  const [imageUrl, setImageUrl] = useState('')
  const [audio, setAudio] = useState<Recording | null>(null)
  const [recording, setRecording] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [sending, setSending] = useState(false)
  const [cameraOpen, setCameraOpen] = useState(false)

  const fileRef = useRef<HTMLInputElement>(null)
  const recorderRef = useRef<RecorderHandle | null>(null)
  const startedAtRef = useRef(0)

  useEffect(() => {
    if (!image) {
      setImageUrl('')
      return
    }
    const blob = new Blob([image.bytes as BlobPart], { type: image.mime })
    const url = URL.createObjectURL(blob)
    setImageUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [image])

  useEffect(() => {
    if (!recording) return
    const timer = window.setInterval(() => {
      const ms = performance.now() - startedAtRef.current
      setElapsed(ms)
      if (ms >= MAX_RECORDING_MS) void stopRecording()
    }, 200)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording])

  async function acceptImage(blob: Blob): Promise<boolean> {
    try {
      setImage(await prepareImage(blob))
      return true
    } catch (error) {
      onError(describeError(error))
      return false
    }
  }

  async function pickImage(file: File | undefined) {
    if (!file) return
    try {
      await acceptImage(file)
    } finally {
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const closeCamera = useCallback(() => setCameraOpen(false), [])

  async function toggleRecording() {
    if (recording) {
      await stopRecording()
      return
    }
    try {
      recorderRef.current = await startRecording()
      startedAtRef.current = performance.now()
      setElapsed(0)
      setRecording(true)
    } catch (error) {
      onError(describeError(error))
    }
  }

  async function stopRecording() {
    const recorder = recorderRef.current
    recorderRef.current = null
    setRecording(false)
    if (!recorder) return
    try {
      const result = await recorder.stop()
      if (result.bytes.length === 0) return
      setAudio(await analyseRecording(result))
    } catch (error) {
      onError(describeError(error))
    }
  }

  async function send() {
    const draft: Draft = {
      text,
      urgency: 'interrupt',
      ...(image ? { image } : {}),
      ...(audio ? { audio } : {}),
    }
    setSending(true)
    try {
      await sendMessage(identity, pairing, draft, () => undefined)
      setText('')
      setImage(null)
      setAudio(null)
      onSent()
    } catch (error) {
      onError(describeError(error))
    } finally {
      setSending(false)
    }
  }

  const canSend = !sending && !recording && (text.trim().length > 0 || Boolean(image) || Boolean(audio))

  return (
    <section className="panel composer">
      <h2>Send to {pairing.tvName}</h2>

      <textarea
        className="composer-text"
        value={text}
        onChange={(event) => setText(event.target.value.slice(0, MAX_TEXT))}
        rows={4}
        placeholder="Message for the TV…"
        disabled={sending}
      />

      {image && imageUrl ? (
        <figure className="attachment">
          <img src={imageUrl} alt="Attachment preview" />
          <figcaption>
            <span>
              {image.width}×{image.height} · {formatBytes(image.bytes.length)}
            </span>
            <button type="button" className="link" onClick={() => setImage(null)} disabled={sending}>
              Remove
            </button>
          </figcaption>
        </figure>
      ) : null}

      {audio ? (
        <div className="attachment audio">
          <div className="wave" aria-hidden="true">
            {Array.from({ length: 24 }, (_, index) => (
              <span key={index} style={{ height: `${18 + ((index * 37) % 62)}%` }} />
            ))}
          </div>
          <div className="audio-meta">
            <span>{formatDuration(audio.durationMs)}</span>
            <span className="muted">{formatBytes(audio.bytes.length)}</span>
          </div>
          <button type="button" className="link" onClick={() => setAudio(null)} disabled={sending}>
            Remove
          </button>
        </div>
      ) : null}

      {cameraOpen ? (
        <CameraCapture
          onCapture={acceptImage}
          onCancel={closeCamera}
          onError={onError}
        />
      ) : (
        <div className="composer-tools">
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(event) => void pickImage(event.target.files?.[0])}
          />
          <button
            type="button"
            className="ghost"
            onClick={() => fileRef.current?.click()}
            disabled={sending || recording || Boolean(image)}
          >
            Photo
          </button>
          <button
            type="button"
            className="ghost"
            onClick={() => setCameraOpen(true)}
            disabled={sending || recording || Boolean(image)}
          >
            Camera
          </button>
          <button
            type="button"
            className={recording ? 'ghost recording' : 'ghost'}
            onClick={() => void toggleRecording()}
            disabled={sending || Boolean(audio)}
          >
            {recording ? `Stop ${formatDuration(elapsed)}` : 'Voice'}
          </button>
        </div>
      )}

      <button type="button" className="primary wide" onClick={() => void send()} disabled={!canSend}>
        {sending ? 'Sending…' : 'Send'}
      </button>

    </section>
  )
}