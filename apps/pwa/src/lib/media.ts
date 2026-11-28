/** Image downscaling and audio capture for the composer. */

export interface PreparedImage {
  bytes: Uint8Array
  mime: string
  width: number
  height: number
}

const MAX_EDGE = 1920

export async function prepareImage(file: Blob): Promise<PreparedImage> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height))
  const width = Math.max(1, Math.round(bitmap.width * scale))
  const height = Math.max(1, Math.round(bitmap.height * scale))

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas is unavailable')
  context.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()

  // WebP is much smaller for photos; fall back to JPEG where it is unsupported.
  let blob = await toBlob(canvas, 'image/webp', 0.82)
  if (!blob || blob.type !== 'image/webp') blob = await toBlob(canvas, 'image/jpeg', 0.85)
  if (!blob) throw new Error('Could not encode the image')

  return {
    bytes: new Uint8Array(await blob.arrayBuffer()),
    mime: blob.type || 'image/jpeg',
    width,
    height,
  }
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality))
}

export interface Recording {
  bytes: Uint8Array
  mime: string
  durationMs: number
  /** Peak-normalisation gain for the player, in millibels. */
  gainMillibel: number
}

const TARGET_PEAK = 0.7
const MAX_GAIN_DB = 12
const MIN_GAIN_DB = -20

/**
 * Measures the recording's peak and returns the gain the player should apply.
 *
 * The bytes are left compressed (Opus in WebM, or AAC in MP4 on iOS), because
 * re-encoding here would multiply the message size for no benefit. The TV applies
 * the gain with a LoudnessEnhancer, so nothing needs to decode for analysis.
 */
export async function analyseRecording(recording: Recording): Promise<Recording> {
  try {
    const context = new AudioContext()
    const decoded = await context.decodeAudioData(recording.bytes.slice().buffer as ArrayBuffer)
    await context.close()

    let peak = 0
    for (let channel = 0; channel < decoded.numberOfChannels; channel += 1) {
      const data = decoded.getChannelData(channel)
      for (let i = 0; i < data.length; i += 1) {
        const value = Math.abs(data[i])
        if (value > peak) peak = value
      }
    }
    if (peak <= 0.001) return recording

    const gainDb = Math.max(MIN_GAIN_DB, Math.min(MAX_GAIN_DB, 20 * Math.log10(TARGET_PEAK / peak)))
    return { ...recording, gainMillibel: Math.round(gainDb * 100) }
  } catch {
    return recording
  }
}

export interface RecorderHandle {
  stop: () => Promise<Recording>
  cancel: () => void
}

export function pickAudioMime(): string {
  const candidates = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']
  for (const mime of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime)) return mime
  }
  return ''
}

/**
 * Records mono speech. 32 kbps is plenty for a voice note and keeps the message a
 * few kilobytes instead of a few hundred.
 */
export async function startRecording(): Promise<RecorderHandle> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microphone is unavailable')

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  const mime = pickAudioMime()
  const recorder = new MediaRecorder(
    stream,
    mime ? { mimeType: mime, audioBitsPerSecond: 32_000 } : { audioBitsPerSecond: 32_000 },
  )
  const chunks: Blob[] = []
  const startedAt = performance.now()

  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data)
  }
  recorder.start()

  const release = () => {
    for (const track of stream.getTracks()) track.stop()
  }

  return {
    cancel() {
      try {
        recorder.stop()
      } catch {
        /* already stopped */
      }
      release()
    },
    stop() {
      return new Promise<Recording>((resolve, reject) => {
        recorder.onerror = () => {
          release()
          reject(new Error('Recording failed'))
        }
        recorder.onstop = async () => {
          release()
          const blob = new Blob(chunks, { type: recorder.mimeType || mime || 'audio/mp4' })
          resolve({
            bytes: new Uint8Array(await blob.arrayBuffer()),
            mime: blob.type || 'audio/mp4',
            durationMs: Math.round(performance.now() - startedAt),
            gainMillibel: 0,
          })
        }
        recorder.stop()
      })
    },
  }
}
