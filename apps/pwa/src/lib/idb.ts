/**
 * Pairing storage.
 *
 * IndexedDB alone is not durable enough: browsers evict it first under storage
 * pressure, and some in-app browsers drop it between sessions. That looked like
 * "the app forgot my TV after an update".
 *
 * Every record is therefore mirrored into localStorage, which survives more
 * situations (and is what the service worker update path never touches). Reads
 * come from whichever copy exists and heal the other one.
 */

const DB_NAME = 'tvmsg'
const VERSION = 1
const STORE = 'kv'
const LS_PREFIX = 'tvmsg:'

let dbPromise: Promise<IDBDatabase> | null = null

function open(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, VERSION)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error ?? new Error('indexeddb open failed'))
    })
  }
  return dbPromise
}

async function idbGet<T>(key: string): Promise<T | undefined> {
  const db = await open()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly')
    const request = tx.objectStore(STORE).get(key)
    request.onsuccess = () => resolve(request.result as T | undefined)
    request.onerror = () => reject(request.error ?? new Error('indexeddb read failed'))
  })
}

async function idbSet(key: string, value: unknown): Promise<void> {
  const db = await open()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).put(value, key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('indexeddb write failed'))
  })
}

async function idbDel(key: string): Promise<void> {
  const db = await open()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).delete(key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('indexeddb delete failed'))
  })
}

function lsGet<T>(key: string): T | undefined {
  try {
    const raw = localStorage.getItem(LS_PREFIX + key)
    return raw === null ? undefined : (JSON.parse(raw) as T)
  } catch {
    return undefined
  }
}

function lsSet(key: string, value: unknown): void {
  try {
    localStorage.setItem(LS_PREFIX + key, JSON.stringify(value))
  } catch {
    /* quota or private mode: the IndexedDB copy still holds it */
  }
}

function lsDel(key: string): void {
  try {
    localStorage.removeItem(LS_PREFIX + key)
  } catch {
    /* ignore */
  }
}

export async function get<T>(key: string): Promise<T | undefined> {
  const mirrored = lsGet<T>(key)
  if (mirrored !== undefined) return mirrored

  const stored = await idbGet<T>(key).catch(() => undefined)
  if (stored !== undefined) lsSet(key, stored)
  return stored
}

export async function set(key: string, value: unknown): Promise<void> {
  // Write the durable copy first: an IndexedDB failure must not lose the pairing.
  lsSet(key, value)
  await idbSet(key, value).catch(() => undefined)
}

export async function del(key: string): Promise<void> {
  lsDel(key)
  await idbDel(key).catch(() => undefined)
}

/** Ask the browser not to evict us. No-op where unsupported. */
export async function requestPersistence(): Promise<void> {
  try {
    if (navigator.storage?.persist) await navigator.storage.persist()
  } catch {
    /* ignore */
  }
}