// マントを IndexedDB に保存・復元する（スキンとは別のデータベース）
// マントは 1 枚のレイヤーで最大 4096×2048（約 32MB）になるので、JSON にせず RGBA 配列のまま、変わったレイヤーだけを保存し、
// 描画のたびではなく、変更が落ち着いてから（DEBOUNCE_MS 後）書き込む
import { capeFromPixels, capeSize } from './cape';
import { documentFromCape, pixelsRevision, type CapeDocument, type CapeLayer } from './capeLayers';

const DB_NAME = 'skin-crafter-cape';
const STORE = 'cape';
const DOCUMENT_KEY = 'document';
const LEGACY_KEY = 'current';
export const CAPE_SAVE_DEBOUNCE_MS = 800;

interface StoredDocument {
  scale: number;
  activeLayerId: string | null;
  layers: Omit<CapeLayer, 'data'>[];
}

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

// 最後に読み書きした、レイヤーごとの版。変わったレイヤーだけを書き込むために使う
let savedRevs = new Map<string, number>();
const layerKey = (id: string) => `layer:${id}`;

export async function loadStoredCape(): Promise<CapeDocument | null> {
  const doc = await run<StoredDocument | undefined>('readonly', (store) => store.get(DOCUMENT_KEY));
  if (!doc) {
    // レイヤーに対応する前の保存（1 枚の画像）
    const stored = await run<StoredCape | undefined>('readonly', (store) => store.get(LEGACY_KEY));
    const cape = stored && capeFromPixels(stored.width, stored.height, stored.data);
    return cape ? documentFromCape(cape) : null;
  }
  const { width, height } = capeSize(doc.scale);
  const pixels = await Promise.all(
    doc.layers.map(({ id }) => run<Uint8ClampedArray | undefined>('readonly', (store) => store.get(layerKey(id))))
  );
  const layers = doc.layers.flatMap((meta, i): CapeLayer[] => {
    const data = pixels[i];
    return data?.length === width * height * 4 ? [{ ...meta, data }] : [];
  });
  savedRevs = new Map(layers.map((l) => [l.id, pixelsRevision(l.data)]));
  return { scale: doc.scale, layers, activeLayerId: doc.activeLayerId };
}

// 同時に書くと savedRevs が食い違うので、前の保存が終わってから次を書く
let saving: Promise<unknown> = Promise.resolve();

// レイヤーの一覧と、前回から変わったレイヤーのピクセルを 1 つのトランザクションで書く
export function saveStoredCape(doc: CapeDocument): Promise<void> {
  const task = saving.then(() => writeDocument(doc));
  saving = task.catch(() => {});
  return task;
}

async function writeDocument(doc: CapeDocument): Promise<void> {
  const revs = new Map(doc.layers.map((l) => [l.id, pixelsRevision(l.data)]));
  await run('readwrite', (store) => {
    const keys = store.getAllKeys();
    keys.onsuccess = () => {
      // 別のタブが消したレイヤーも書き直せるよう、実際に入っているものを見る
      const existing = new Set(keys.result.map(String));
      for (const layer of doc.layers) {
        const key = layerKey(layer.id);
        if (savedRevs.get(layer.id) !== revs.get(layer.id) || !existing.has(key)) store.put(layer.data, key);
        existing.delete(key);
      }
      // 使わなくなったレイヤーと、レイヤーに対応する前の保存を消す
      for (const key of existing) if (key !== DOCUMENT_KEY) store.delete(key);
      const stored: StoredDocument = {
        scale: doc.scale,
        activeLayerId: doc.activeLayerId,
        layers: doc.layers.map(({ data: _data, ...meta }) => meta),
      };
      store.put(stored, DOCUMENT_KEY);
    };
    return keys;
  });
  savedRevs = revs;
}

// 変更を間引いて保存する。flush() で待っている保存をすぐ行う
export function createCapeSaver(getDocument: () => CapeDocument, delay = CAPE_SAVE_DEBOUNCE_MS) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (timer === null) return Promise.resolve();
    clearTimeout(timer);
    timer = null;
    return saveStoredCape(getDocument()).catch((error) => console.error('Failed to save cape:', error));
  };
  const schedule = () => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => void flush(), delay);
  };
  return { schedule, flush };
}
