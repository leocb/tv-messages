import type { Env } from './env'
import { HTTPException } from 'hono/http-exception'

export type DeviceKind = 'tv' | 'phone'

export interface Device {
  id: string
  kind: DeviceKind
  name: string
  /** For a TV this is its own id. For a phone, the TV it is paired with. */
  tv_id: string
  pub_key: string
  fcm_token: string | null
}

export interface MessageRow {
  id: string
  tv_id: string
  from_device_id: string
  urgency: 'normal' | 'interrupt'
  frames: number
  byte_size: number
  plain_sha256: string
  stage: MessageStage
  created_at: number
  updated_at: number
  expires_at: number
}

export const STAGES = ['stored', 'fetched', 'displayed', 'played'] as const
export type MessageStage = (typeof STAGES)[number]

export function stageRank(stage: MessageStage): number {
  return STAGES.indexOf(stage)
}

export type AppEnv = {
  Bindings: Env
  Variables: { device: Device }
}

export function badRequest(message: string): never {
  throw new HTTPException(400, { message })
}

export function notFound(message: string): never {
  throw new HTTPException(404, { message })
}

export function conflict(message: string): never {
  throw new HTTPException(409, { message })
}