// マントを IndexedDB に保存・復元する（スキンとは別のデータベース）
// マントは最大 4096×2048（約 32MB）になるので、JSON にせず RGBA 配列のまま保存し、
// 描画のたびではなく、変更が落ち着いてから（DEBOUNCE_MS 後）書き込む
import { capeFromPixels, type CapeTexture } from './cape';

const DB_NAME = 'skin-crafter-cape';
const STORE = 'cape';
const KEY = 'current';
export const CAPE_SAVE_DEBOUNCE_MS = 800;

interface StoredCape {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    dbPromise.catch(() => {
      dbPromise = null;
    });
  }
  return dbPromise;
}

function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const request = action(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(request.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      })
  );
}

export async function loadStoredCape(): Promise<CapeTexture | null> {
  const stored = await run<StoredCape | undefined>('readonly', (store) => store.get(KEY));
  if (!stored) return null;
  return capeFromPixels(stored.width, stored.height, stored.data);
}

export function saveStoredCape(cape: CapeTexture): Promise<void> {
  const value: StoredCape = { width: cape.width, height: cape.height, data: cape.data };
  return run('readwrite', (store) => store.put(value, KEY)).then(() => undefined);
}

// 変更を間引いて保存する。flush() で待っている保存をすぐ行う
export function createCapeSaver(getCape: () => CapeTexture, delay = CAPE_SAVE_DEBOUNCE_MS) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (timer === null) return Promise.resolve();
    clearTimeout(timer);
    timer = null;
    return saveStoredCape(getCape()).catch((error) => console.error('Failed to save cape:', error));
  };
  const schedule = () => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => void flush(), delay);
  };
  return { schedule, flush };
}
