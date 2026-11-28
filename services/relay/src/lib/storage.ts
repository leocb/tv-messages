import type { Env } from '../env'

export function frameKey(tvId: string, messageId: string, frame: number): string {
  return `${tvId}/${messageId}/${frame}`
}

export async function deleteFrames(env: Env, tvId: string, messageId: string, frames: number): Promise<void> {
  const keys: string[] = []
  for (let i = 0; i < frames; i += 1) keys.push(frameKey(tvId, messageId, i))
  await env.BLOB.delete(keys)
}