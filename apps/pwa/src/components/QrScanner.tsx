import { useCallback, useEffect, useRef, useState } from 'react'
import jsQR from 'jsqr'

interface QrScannerProps {
  onResult: (text: string) => void
  onError: (message: string) => void
}

/** Cap for the crop-zoom fallback when the camera has no hardware zoom. */
const MAX_DIGITAL_ZOOM = 4
const ZOOM_APPLY_MS = 60

interface ZoomCaps {
  min: number
  max: number
  step: number
}

/**
 * Camera QR scanning.
 *
 * Focus: requests continuous autofocus through constraints and then re-applies
 * it, because several Android browsers ignore `focusMode` on the first pass.
 *
 * Zoom: pinch on the preview. Uses the camera's hardware zoom when the track
 * exposes `zoom`; otherwise it crops the frame before decoding, which is the
 * only way to get closer on iOS Safari, and scales the preview to match.
 */
export function QrScanner({ onResult, onError }: QrScannerProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [active, setActive] = useState(false)
  const [digitalZoom, setDigitalZoom] = useState(1)

  const trackRef = useRef<MediaStreamTrack | null>(null)
  const zoomRef = useRef(1)
  const hardwareZoom = useRef<ZoomCaps | null>(null)
  const lastZoomAt = useRef(0)
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const pinch = useRef<{ distance: number; zoom: number } | null>(null)
  const tap = useRef<{ x: number; y: number; at: number; id: number } | null>(null)

  const stop = useCallback(() => {
    const video = videoRef.current
    const stream = video?.srcObject as MediaStream | null
    if (stream) for (const track of stream.getTracks()) track.stop()
    if (video) video.srcObject = null
    trackRef.current = null
    pointers.current.clear()
    pinch.current = null
    setActive(false)
  }, [])

  useEffect(() => stop, [stop])

  const applyZoom = useCallback((value: number) => {
    const caps = hardwareZoom.current

    if (caps) {
      // Camera zoom goes through the driver: throttle it, but always remember the
      // latest target so a stalled gesture still ends where the fingers stopped.
      const next = Math.min(caps.max, Math.max(caps.min, value))
      zoomRef.current = next
      const now = performance.now()
      if (now - lastZoomAt.current < ZOOM_APPLY_MS) return
      lastZoomAt.current = now
      void trackRef.current
        ?.applyConstraints({ advanced: [{ zoom: next } as MediaTrackConstraintSet] })
        .catch(() => undefined)
      return
    }

    // Software crop is free: track every frame of the gesture.
    const next = Math.min(MAX_DIGITAL_ZOOM, Math.max(1, value))
    zoomRef.current = next
    setDigitalZoom(next)
  }, [])

  const start = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          // Ignored where unsupported; matters on Android Chrome.
          advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
        },
        audio: false,
      })

      const track = stream.getVideoTracks()[0]
      trackRef.current = track ?? null
      zoomRef.current = 1
      setDigitalZoom(1)

      const capabilities = (
        track as unknown as { getCapabilities?: () => { zoom?: ZoomCaps } }
      )?.getCapabilities?.()

      if (capabilities?.zoom) {
        hardwareZoom.current = {
          min: capabilities.zoom.min,
          max: capabilities.zoom.max,
          step: capabilities.zoom.step || 0.1,
        }
        zoomRef.current = Math.min(capabilities.zoom.max, Math.max(capabilities.zoom.min, 1))
      } else {
        hardwareZoom.current = null
      }

      // Ask again after the track is live; some devices only accept it here.
      await track
        ?.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] })
        .catch(() => undefined)

      const video = videoRef.current
      if (!video) return
      video.srcObject = stream
      await video.play()
      setActive(true)
    } catch {
      onError('Could not open the camera — paste the pairing code instead')
    }
  }, [onError])

  useEffect(() => {
    if (!active) return
    const canvas = canvasRef.current
    const video = videoRef.current
    if (!canvas || !video) return

    let raf = 0
    let stopped = false

    const detector =
      'BarcodeDetector' in window
        ? new (
            window as unknown as {
              BarcodeDetector: new (options: { formats: string[] }) => {
                detect: (source: CanvasImageSource) => Promise<Array<{ rawValue: string }>>
              }
            }
          ).BarcodeDetector({ formats: ['qr_code'] })
        : null

    const tick = async () => {
      if (stopped) return
      if (video.readyState >= 2) {
        const width = video.videoWidth
        const height = video.videoHeight
        if (width && height) {
          const context = canvas.getContext('2d', { willReadFrequently: true })
          if (context) {
            // Hardware zoom already changes the frame; only crop when we had to
            // emulate zoom in software.
            const zoom = hardwareZoom.current ? 1 : zoomRef.current
            canvas.width = width
            canvas.height = height

            if (zoom > 1) {
              const cropWidth = width / zoom
              const cropHeight = height / zoom
              context.drawImage(
                video,
                (width - cropWidth) / 2,
                (height - cropHeight) / 2,
                cropWidth,
                cropHeight,
                0,
                0,
                width,
                height,
              )
            } else {
              context.drawImage(video, 0, 0, width, height)
            }

            if (detector) {
              try {
                const hits = await detector.detect(canvas)
                if (hits.length > 0) {
                  stop()
                  onResult(hits[0].rawValue)
                  return
                }
              } catch {
                /* transient decode failure, keep scanning */
              }
            } else {
              const frame = context.getImageData(0, 0, width, height)
              const found = jsQR(frame.data, width, height, { inversionAttempts: 'dontInvert' })
              if (found?.data) {
                stop()
                onResult(found.data)
                return
              }
            }
          }
        }
      }
      raf = requestAnimationFrame(() => void tick())
    }

    void tick()
    return () => {
      stopped = true
      cancelAnimationFrame(raf)
    }
  }, [active, onResult, stop])

  /** Tap the preview to force a refocus pass; some browsers ignore continuous AF. */
  const refocus = useCallback(() => {
    const track = trackRef.current
    if (!track) return
    void track
      .applyConstraints({ advanced: [{ focusMode: 'single-shot' } as MediaTrackConstraintSet] })
      .then(() => {
        window.setTimeout(() => {
          void track
            ?.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] })
            .catch(() => undefined)
        }, 1200)
      })
      .catch(() => undefined)
  }, [])

  const distance = () => {
    const [a, b] = [...pointers.current.values()]
    if (!a || !b) return 0
    return Math.hypot(a.x - b.x, a.y - b.y)
  }

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (pointers.current.size === 1) {
      tap.current = { x: event.clientX, y: event.clientY, at: performance.now(), id: event.pointerId }
    } else {
      tap.current = null
    }
    if (pointers.current.size === 2) {
      pinch.current = { distance: distance(), zoom: zoomRef.current }
    }
  }

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(event.pointerId)) return
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (pointers.current.size === 2 && pinch.current && pinch.current.distance > 0) {
      applyZoom((pinch.current.zoom * distance()) / pinch.current.distance)
    }
  }

  const endPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    const started = tap.current
    pointers.current.delete(event.pointerId)
    if (pointers.current.size < 2) pinch.current = null

    if (started && started.id === event.pointerId) {
      const moved = Math.hypot(event.clientX - started.x, event.clientY - started.y)
      const quick = performance.now() - started.at < 400
      if (moved < 12 && quick) refocus()
      tap.current = null
    }
  }

  return (
    <div
      className="scanner"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endPointer}
      onPointerCancel={endPointer}
      onPointerLeave={endPointer}
    >
      <div className="scanner-frame">
        <video
          ref={videoRef}
          playsInline
          muted
          className={active ? 'live' : ''}
          style={
            hardwareZoom.current || digitalZoom === 1
              ? undefined
              : { transform: `scale(${digitalZoom})` }
          }
        />
        {active && digitalZoom > 1 && !hardwareZoom.current ? (
          <span className="zoom-badge">{digitalZoom.toFixed(1)}×</span>
        ) : null}
      </div>
      <canvas ref={canvasRef} hidden />
      {!active ? (
        <button type="button" className="ghost wide" onClick={() => void start()}>
          Open camera
        </button>
      ) : (
        <button type="button" className="ghost wide" onClick={stop}>
          Stop camera
        </button>
      )}
      {active ? (
        <p className="muted small zoom-hint">Pinch to zoom · tap to refocus</p>
      ) : null}
    </div>
  )
}