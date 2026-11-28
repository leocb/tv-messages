export function formatRelative(timestamp: number): string {
  const delta = Date.now() - timestamp
  if (delta < 45_000) return 'just now'
  if (delta < 90_000) return '1 min ago'
  if (delta < 60 * 60_000) return `${Math.round(delta / 60_000)} min ago`
  if (delta < 24 * 60 * 60_000) return `${Math.round(delta / (60 * 60_000))} h ago`
  return new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000)
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}