import { b64u, sealMessage, splitFrames, unb64u } from '../protocol'
import type { InputItem, Urgency } from '../protocol'
import type { StoredIdentity, StoredPairing } from './session'
import { nextSeq } from './session'
import { Relay } from './relay'

export type SendProgress = (stage: string, done: number, total: number) => void

export interface Draft {
  text: string
  image?: { bytes: Uint8Array; mime: string; width: number; height: number }
  audio?: { bytes: Uint8Array; mime: string; durationMs: number; gainMillibel: number }
  urgency: Urgency
}

export const MAX_MESSAGE_BYTES = 15 * 1024 * 1024

export async function sendMessage(
  identity: StoredIdentity,
  pairing: StoredPairing,
  draft: Draft,
  onProgress: SendProgress,
): Promise<string> {
  const items: InputItem[] = []
  const text = draft.text.trim()
  if (text) items.push({ type: 'text', text })
  if (draft.image) {
    items.push({
      type: 'image',
      mime: draft.image.mime,
      bytes: draft.image.bytes,
      width: draft.image.width,
      height: draft.image.height,
    })
  }
  if (draft.audio) {
    items.push({
      type: 'audio',
      mime: draft.audio.mime,
      bytes: draft.audio.bytes,
      durationMs: draft.audio.durationMs,
      gainMillibel: draft.audio.gainMillibel,
    })
  }
  if (items.length === 0) throw new Error('Write something first')

  const seq = await nextSeq(pairing.tvId)
  onProgress('Sending', 0, 1)

  const sealed = await sealMessage({
    authKey: unb64u(pairing.authKey),
    recipientPublic: unb64u(pairing.tvPublic),
    seq,
    id: crypto.randomUUID(),
    toDeviceId: pairing.tvId,
    fromDeviceId: pairing.deviceId,
    fromName: identity.name,
    urgency: draft.urgency,
    items,
  })

  if (sealed.blob.length > MAX_MESSAGE_BYTES) {
    throw new Error('Message is larger than 15 MB — trim the media')
  }

  const relay = new Relay(pairing.relay, pairing.token)
  const frames = splitFrames(sealed.blob)

  for (const [index, frame] of frames.entries()) {
    onProgress('Sending', index, frames.length)
    await relay.putFrame(sealed.header.id, index, frame)
  }
  await relay.commit(sealed.header.id, {
    urgency: sealed.header.urgency,
    frames: sealed.frames,
    sha256: sealed.sha256,
  })

  console.debug('sent', sealed.header.id, `${sealed.blob.length} bytes`, b64u(sealed.blob.slice(0, 4)))
  return sealed.header.id
}