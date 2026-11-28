import { RelayError } from './relay'

/**
 * UI copy should never leak transport or protocol details. The real error is
 * logged; the person gets something they can act on.
 */
export function describeError(error: unknown): string {
  if (error instanceof RelayError) {
    console.warn('relay error', error.status, error.message)
    if (error.status === 401 || error.status === 403) return 'This phone is not paired with that TV any more.'
    if (error.status === 404) return 'That code has expired. Scan a new one on the TV.'
    if (error.status === 409) return 'That TV is already paired with another phone.'
    if (error.status === 413) return 'That message is too large. Try a smaller photo or a shorter recording.'
    if (error.status === 429) return 'Too many attempts. Wait a minute and try again.'
    if (error.status >= 500) return 'The service is busy. Try again in a moment.'
    return 'Something went wrong. Try again.'
  }

  const message = error instanceof Error ? error.message : String(error)
  if (/expired/i.test(message)) return 'That code has expired. Scan a new one on the TV.'
  if (/network|fetch|offline/i.test(message)) return 'No connection. Check your network and try again.'
  console.warn('unexpected error', message)
  return 'Something went wrong. Try again.'
}
