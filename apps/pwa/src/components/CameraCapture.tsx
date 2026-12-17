import { useEffect, useRef, useState } from 'react'

interface CameraCaptureProps {
  /** Returns true when the captured frame was accepted and the camera may close. */
  onCapture: (photo: Blob) => Promise<boolean>
  onCancel: () => void
  onError: (message: string) => void
}

type Facing = 'environment' | 'user'

interface CameraCaps {
  torch?: boolean
  focusMode?: string[]
}

interface FocusPoint {
  x: number
  y: number
  key: number
}

function advanced(constraint: Record<string, unknown>): MediaTrackConstraintSet {
  return constraint as unknown as MediaTrackConstraintSet
}

/**
 * Live camera preview for taking a photo to send.
 *
 * Same rear-camera and continuous-autofocus setup as the QR scanner: some
 * Android browsers ignore `focusMode` until it is applied to a live track.
 * The preview shows the full sensor frame, and tapping it points the camera
 * at that spot before resuming continuous autofocus.
 */
export function CameraCapture({ onCapture, onCancel, onError }: CameraCaptureProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const trackRef = useRef<MediaStreamTrack | null>(null)
  const torchRef = useRef(false)

  const [facing, setFacing] = useState<Facing>('environment')
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [ratio, setRatio] = useState<number | null>(null)
  const [torchSupported, setTorchSupported] = useState(false)
  const [torch, setTorch] = useState(false)
  const [focusPoint, setFocusPoint] = useState<FocusPoint | null>(null)

  useEffect(() => {
    let cancelled = false
    let stream: MediaStream | null = null
    let element: HTMLVideoElement | null = null

    const release = () => {
      if (stream) for (const track of stream.getTracks()) track.stop()
      if (element) element.srcObject = null
      trackRef.current = null
    }

    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facing },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            advanced: [advanced({ focusMode: 'continuous' })],
          },
          audio: false,
        })
        if (cancelled) {
          release()
          return
        }

        const track = stream.getVideoTracks()[0] ?? null
        trackRef.current = track
        const caps = (
          track as unknown as { getCapabilities?: () => CameraCaps }
        )?.getCapabilities?.()
        const hasTorch = caps?.torch === true

        // Ask again after the track is live; some devices only accept it here.
        await track
          ?.applyConstraints({ advanced: [advanced({ focusMode: 'continuous' })] })
          .catch(() => undefined)
        if (cancelled) {
          release()
          return
        }

        const video = videoRef.current
        if (!video) {
          release()
          return
        }
        element = video
        video.srcObject = stream
        await video.play()
        if (cancelled) {
          release()
          return
        }
        torchRef.current = false
        setTorch(false)
        setTorchSupported(hasTorch)
        setReady(true)
      } catch {
        if (cancelled) return
        if (facing === 'user') {
          onError('Could not switch camera')
          setFacing('environment')
        } else {
          onError('Could not open the camera — choose a photo instead')
          onCancel()
        }
      }
    })()

    return () => {
      cancelled = true
      release()
    }
  }, [facing, onCancel, onError])

  useEffect(() => {
    if (!focusPoint) return
    const timer = window.setTimeout(() => setFocusPoint(null), 800)
    return () => window.clearTimeout(timer)
  }, [focusPoint])

  function syncRatio() {
    const video = videoRef.current
    if (!video || !video.videoWidth || !video.videoHeight) return
    setRatio(video.videoWidth / video.videoHeight)
  }

  function flip() {
    torchRef.current = false
    setTorch(false)
    setTorchSupported(false)
    setReady(false)
    setRatio(null)
    setFocusPoint(null)
    setFacing((current) => (current === 'environment' ? 'user' : 'environment'))
  }

  async function toggleTorch() {
    const track = trackRef.current
    if (!track || !torchSupported || busy) return
    const next = !torch
    try {
      await track.applyConstraints({ advanced: [advanced({ torch: next })] })
      torchRef.current = next
      setTorch(next)
    } catch {
      onError('Could not toggle the torch')
    }
  }

  function focusAt(track: MediaStreamTrack, x: number, y: number) {
    const restore = () => {
      window.setTimeout(() => {
        if (trackRef.current !== track) return
        const constraint: Record<string, unknown> = { focusMode: 'continuous' }
        if (torchRef.current) constraint.torch = true
        void track.applyConstraints({ advanced: [advanced(constraint)] }).catch(() => undefined)
      }, 1200)
    }

    const withTorch = torchRef.current ? { torch: true } : {}
    void (async () => {
      try {
        await track.applyConstraints({
          advanced: [
            advanced({
              focusMode: 'single-shot',
              pointsOfInterest: [{ x, y }],
              ...withTorch,
            }),
          ],
        })
      } catch {
        try {
          await track.applyConstraints({
            advanced: [advanced({ focusMode: 'single-shot', ...withTorch })],
          })
        } catch {
          /* this camera cannot focus manually */
        }
      }
      restore()
    })()
  }

  function onFrameClick(event: React.MouseEvent<HTMLDivElement>) {
    const video = videoRef.current
    const frame = frameRef.current
    const track = trackRef.current
    if (!video || !frame || !track || !ready || busy) return
    if (!video.videoWidth || !video.videoHeight) return

    // Map the tap into the video's rendered box, accounting for letterboxing.
    const rect = frame.getBoundingClientRect()
    const videoAspect = video.videoWidth / video.videoHeight
    const boxAspect = rect.width / rect.height
    let width = rect.width
    let height = rect.height
    if (videoAspect > boxAspect) height = rect.width / videoAspect
    else width = rect.height * videoAspect
    const left = rect.left + (rect.width - width) / 2
    const top = rect.top + (rect.height - height) / 2
    const px = (event.clientX - left) / width
    const py = (event.clientY - top) / height
    if (px < 0 || px > 1 || py < 0 || py > 1) return

    // The front preview is mirrored so it matches the user's motion.
    const x = facing === 'user' ? 1 - px : px

    setFocusPoint({ x: px * 100, y: py * 100, key: Date.now() })
    focusAt(track, x, py)
  }

  async function capture() {
    const video = videoRef.current
    if (!video || !ready || busy) return
    const width = video.videoWidth
    const height = video.videoHeight
    if (!width || !height) {
      onError('Camera is not ready yet')
      return
    }

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) {
      onError('Could not capture the photo')
      return
    }
    // Mirror the selfie so the saved photo matches the preview.
    if (facing === 'user') {
      context.translate(width, 0)
      context.scale(-1, 1)
    }
    context.drawImage(video, 0, 0, width, height)

    setBusy(true)
    try {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', 0.95),
      )
      if (!blob) {
        onError('Could not capture the photo')
        setBusy(false)
        return
      }
      const accepted = await onCapture(blob)
      if (accepted) {
        onCancel()
        return
      }
      setBusy(false)
    } catch {
      onError('Could not capture the photo')
      setBusy(false)
    }
  }

  return (
    <div className="camera">
      <div
        ref={frameRef}
        className="camera-frame"
        style={ratio ? { aspectRatio: String(ratio) } : undefined}
        onClick={onFrameClick}
      >
        <video
          ref={videoRef}
          playsInline
          muted
          className={ready ? 'live' : ''}
          style={facing === 'user' ? { transform: 'scaleX(-1)' } : undefined}
          onLoadedMetadata={syncRatio}
        />
        {focusPoint ? (
          <span
            key={focusPoint.key}
            className="focus-ring"
            style={{ left: `${focusPoint.x}%`, top: `${focusPoint.y}%` }}
            aria-hidden="true"
          />
        ) : null}
      </div>
      <p className="muted small camera-hint">Tap the preview to focus</p>
      <div className="camera-controls">
        <div className="row-actions">
          <button type="button" className="ghost" onClick={flip} disabled={busy}>
            Flip
          </button>
          {torchSupported ? (
            <button
              type="button"
              className={torch ? 'ghost armed' : 'ghost'}
              onClick={() => void toggleTorch()}
              disabled={busy || !ready}
              aria-pressed={torch}
            >
              Torch
            </button>
          ) : null}
        </div>
        <div className="row-actions">
          <button type="button" className="ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => void capture()}
            disabled={!ready || busy}
          >
            {busy ? 'Preparing…' : 'Take photo'}
          </button>
        </div>
      </div>
    </div>
  )
}
