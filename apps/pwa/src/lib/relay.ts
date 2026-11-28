export interface RoomStatus {
  room: string
  tv_id: string
  status: 'waiting' | 'joined' | 'confirmed' | 'approved' | 'cancelled'
  expires_at: number
  phone: { id: string; name: string; pub_key: string } | null
}

export interface OutboxMessage {
  id: string
  urgency: 'normal' | 'interrupt'
  frames: number
  byte_size: number
  stage: 'stored' | 'fetched' | 'displayed' | 'played'
  created_at: number
  updated_at: number
  expires_at: number
}

export class RelayError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'RelayError'
    this.status = status
  }
}

export class Relay {
  readonly base: string
  private token: string | null

  constructor(base: string, token?: string) {
    this.base = base.replace(/\/+$/, '')
    this.token = token ?? null
  }

  private async call<T>(method: string, path: string, body?: unknown, init: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = { ...(init.headers as Record<string, string>) }
    if (this.token) headers.authorization = `Bearer ${this.token}`
    if (body !== undefined && !(body instanceof Uint8Array)) headers['content-type'] = 'application/json'

    const response = await fetch(`${this.base}${path}`, {
      ...init,
      method,
      headers,
      body: (body instanceof Uint8Array ? body : body === undefined ? undefined : JSON.stringify(body)) as BodyInit | undefined,
    })

    if (response.status === 204) return undefined as T
    const text = await response.text()
    const payload = text ? JSON.parse(text) : {}

    if (!response.ok) {
      throw new RelayError(response.status, payload.error ?? `relay returned ${response.status}`)
    }
    return payload as T
  }

  health(): Promise<{ ok: boolean }> {
    return this.call('GET', '/v1/health')
  }

  createRoom(record: { tv_id: string; name: string; pub_key: string; token_hash: string }) {
    return this.call<{ room: string; tv_id: string; expires_at: number }>('POST', '/v1/pair/room', record)
  }

  roomStatus(room: string) {
    return this.call<RoomStatus>('GET', `/v1/pair/room/${room}`)
  }

  join(room: string, record: { id: string; name: string; pub_key: string; token_hash: string }) {
    return this.call<{ status: string }>('POST', `/v1/pair/room/${room}/join`, record)
  }

  confirm(room: string, id: string) {
    return this.call<{ status: string }>('POST', `/v1/pair/room/${room}/confirm`, { id })
  }

  approve(room: string) {
    return this.call<{ status: string; device_id: string }>('POST', `/v1/pair/room/${room}/approve`)
  }

  putFrame(id: string, index: number, bytes: Uint8Array) {
    return this.call<void>('PUT', `/v1/msg/${id}/frame/${index}`, bytes, {
      headers: { 'content-type': 'application/octet-stream' },
    })
  }

  commit(id: string, body: { urgency: string; frames: number; sha256: string }) {
    return this.call<{ id: string; stage: string }>('POST', `/v1/msg/${id}/commit`, body)
  }

  outbox(since = 0) {
    return this.call<{ messages: OutboxMessage[] }>('GET', `/v1/outbox?since=${since}`)
  }

  devices() {
    return this.call<{ devices: Array<{ id: string; name: string; kind: string; last_seen_at: number }> }>(
      'GET',
      '/v1/devices',
    )
  }

  registerPush(fcmToken: string) {
    return this.call<{ ok: boolean }>('POST', '/v1/push', { fcm_token: fcmToken })
  }
}