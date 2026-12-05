// Fast 2-tier cache: synchronous in-memory LRU + persistent IndexedDB

const DB_NAME = 'chart_candles_db_v2';
const STORE_NAME = 'candles';
const DB_VERSION = 1;
const MAX_MEM_ENTRIES = 16;

let dbPromise = null;
const memoryCache = new Map(); // key -> candles[]

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function makeKey(symbol, interval) {
  return `${symbol}_${interval}`;
}

function setMemory(key, candles) {
  if (memoryCache.has(key)) memoryCache.delete(key);
  memoryCache.set(key, candles);
  if (memoryCache.size > MAX_MEM_ENTRIES) {
    const oldestKey = memoryCache.keys().next().value;
    memoryCache.delete(oldestKey);
  }
}

export function getMemoryCachedCandles(symbol, interval) {
  const key = makeKey(symbol, interval);
  const hit = memoryCache.get(key);
  if (!hit) return null;
  // Refresh LRU order
  memoryCache.delete(key);
  memoryCache.set(key, hit);
  return hit;
}

export async function loadCachedCandles(symbol, interval) {
  const key = makeKey(symbol, interval);
  const mem = getMemoryCachedCandles(symbol, interval);
  if (mem) return mem;

  try {
    const db = await openDb();
    const candles = await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result?.candles || []);
      req.onerror = () => resolve([]);
    });
    if (candles.length > 0) setMemory(key, candles);
    return candles;
  } catch {
    return [];
  }
}

export function saveCachedCandles(symbol, interval, candles) {
  const key = makeKey(symbol, interval);
  const toStore = candles.length > 35000 ? candles.slice(candles.length - 35000) : candles;
  setMemory(key, toStore);

  // Persist asynchronously without blocking main thread rendering
  const write = async () => {
    try {
      const db = await openDb();
      await new Promise((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put({
          key,
          candles: toStore,
          updatedAt: Date.now(),
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // Ignore quota/storage errors
    }
  };

  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(() => write(), { timeout: 1500 });
  } else {
    setTimeout(write, 50);
  }
}
