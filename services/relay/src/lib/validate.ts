import { badRequest } from '../types'

export function str(value: unknown, field: string, maxLength = 256): string {
  if (typeof value !== 'string' || value.length === 0) badRequest(`${field} must be a non-empty string`)
  if (value.length > maxLength) badRequest(`${field} is longer than ${maxLength}`)
  return value
}

export function int(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) badRequest(`${field} must be an integer`)
  if (value < min || value > max) badRequest(`${field} must be between ${min} and ${max}`)
  return value
}

export function hex(value: unknown, field: string, length: number): string {
  const raw = str(value, field, length)
  if (raw.length !== length || !/^[0-9a-f]+$/i.test(raw)) {
    badRequest(`${field} must be a ${length} character hex string`)
  }
  return raw.toLowerCase()
}

export function oneOf<T extends string>(value: unknown, field: string, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    badRequest(`${field} must be one of: ${allowed.join(', ')}`)
  }
  return value as T
}

export function uuid(value: unknown, field: string): string {
  const raw = str(value, field, 36)
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) {
    badRequest(`${field} must be a uuid`)
  }
  return raw.toLowerCase()
}

export function b64uToken(value: unknown, field: string): string {
  const raw = str(value, field, 128)
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(raw)) badRequest(`${field} must be base64url`)
  return raw
}

export async function json<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T
  } catch {
    badRequest('body must be valid JSON')
  }
}