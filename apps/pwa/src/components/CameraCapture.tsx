import { useEffect, useRef, useState } from 'react'

interface CameraCaptureProps {
  /** Returns true when the captured frame was accepted and the camera may close. */
  onCapture: (photo: Blob) => Promise<boolean>
  onCancel: () => void
  onError: (message: string) => void
}

/**
 * Live camera preview for taking a photo to send.
 *
 * Same rear-camera and continuous-autofocus setup as the QR scanner: some
 * Android browsers ignore `focusMode` until it is applied to a live track.
 */
export function CameraCapture({ onCapture, onCancel, onError }: CameraCaptureProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    let stream: MediaStream | null = null
    let element: HTMLVideoElement | null = null

    const release = () => {
      if (stream) for (const track of stream.getTracks()) track.stop()
      if (element) element.srcObject = null
    }

    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
          },
          audio: false,
        })
        if (cancelled) {
          release()
          return
        }

        const track = stream.getVideoTracks()[0]
        await track
          ?.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] })
          .catch(() => undefined)

        const video = videoRef.current
        if (!video) {
          release()
          return
        }
        element = video
        video.srcObject = stream
        await video.play()
        if (!cancelled) setReady(true)
      } catch {
        if (!cancelled) {
          onError('Could not open the camera — choose a photo instead')
          onCancel()
        }
      }
    })()

    return () => {
      cancelled = true
      release()
    }
  }, [onCancel, onError])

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
      <div className="camera-frame">
        <video ref={videoRef} playsInline muted className={ready ? 'live' : ''} />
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
  )
}
