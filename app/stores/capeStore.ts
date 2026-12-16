// マントの編集状態（スキンのストアとは独立）
// ピクセルは cape.data を直接書き換え、version を進めて再描画を知らせる。
// 元に戻す・やり直しは、変わった矩形の前後だけを記録する（大きなマントでもメモリを抑える）
import { create } from 'zustand';
import {
  type CapeTexture,
  type Placement,
  CAPE_REGIONS,
  clampCapeScale,
  compositeOver,
  createCape,
  fitPlacement,
  resizeCape,
  scaleRect,
} from '../lib/cape';
import type { RGBA } from '../types/editor';
import { createCapeSaver, loadStoredCape } from '../lib/capePersistence';

type Rect = { x: number; y: number; width: number; height: number };

type CapePatch =
  | { type: 'rect'; rect: Rect; before: Uint8ClampedArray; after: Uint8ClampedArray }
  | { type: 'replace'; before: CapeTexture; after: CapeTexture };

// 履歴に使うメモリの上限（バイト）と件数の上限
export const CAPE_HISTORY_MAX_BYTES = 256 * 1024 * 1024;
export const CAPE_HISTORY_MAX_ENTRIES = 50;

// 貼り付け中の画像（確定するまではマントに書き込まない）
export interface PlacingImage {
  image: CanvasImageSource;
  name: string;
  width: number;
  height: number;
  placement: Placement;
  smooth: boolean;
  keepAspect: boolean;
}

const TARGET_HASH_KEY = 'skin-crafter:cape-target-hash';

function readTargetHash(): string | null {
  try {
    return localStorage.getItem(TARGET_HASH_KEY);
  } catch {
    return null;
  }
}

interface CapeState {
  cape: CapeTexture;
  placing: PlacingImage | null;
  // Minecraft のキャッシュで差し替えるマントのファイル名（テクスチャのハッシュ）
  targetHash: string | null;
  version: number;
  history: CapePatch[];
  historyIndex: number;

  // 一連の描画（ストロークや矩形）。beginEdit → paint/fillRect … → commitEdit で 1 件の履歴になる
  beginEdit: () => void;
  paint: (x: number, y: number, color: RGBA | null, size?: number) => void;
  paintLine: (x0: number, y0: number, x1: number, y1: number, color: RGBA | null, size?: number) => void;
  fillRect: (x0: number, y0: number, x1: number, y1: number, color: RGBA | null) => void;
  commitEdit: () => void;

  // 画像（マント全体と同じ大きさの RGBA）を clip の範囲だけ重ねる。1 件の履歴になる
  placeImage: (pixels: Uint8ClampedArray, clip: Placement) => void;
  // マント全体を置き換える（読み込み・新規作成・倍率の変更）。1 件の履歴になる
  replaceCape: (cape: CapeTexture) => void;
  setScale: (scale: number) => void;
  getPixel: (x: number, y: number) => RGBA | null;

  undo: () => void;
  redo: () => void;

  // 画像を貼る: 外側の面に収まる位置から始め、移動・拡大縮小してから確定（placeImage）する
  startPlacing: (image: CanvasImageSource, width: number, height: number, name: string) => void;
  updatePlacing: (changes: Partial<Omit<PlacingImage, 'image' | 'width' | 'height' | 'name'>>) => void;
  cancelPlacing: () => void;

  setTargetHash: (hash: string | null) => void;
}

// 描画中の状態（ストアの外に持ち、描画のたびに set しない）
let editBefore: Uint8ClampedArray | null = null;
let dirty: { x0: number; y0: number; x1: number; y1: number } | null = null;

function markDirty(x0: number, y0: number, x1: number, y1: number) {
  if (!dirty) dirty = { x0, y0, x1, y1 };
  else {
    dirty.x0 = Math.min(dirty.x0, x0);
    dirty.y0 = Math.min(dirty.y0, y0);
    dirty.x1 = Math.max(dirty.x1, x1);
    dirty.y1 = Math.max(dirty.y1, y1);
  }
}

function copyRect(data: Uint8ClampedArray, width: number, rect: Rect): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rect.width * rect.height * 4);
  for (let y = 0; y < rect.height; y++) {
    const start = ((rect.y + y) * width + rect.x) * 4;
    out.set(data.subarray(start, start + rect.width * 4), y * rect.width * 4);
  }
  return out;
}

function pasteRect(data: Uint8ClampedArray, width: number, rect: Rect, pixels: Uint8ClampedArray) {
  for (let y = 0; y < rect.height; y++) {
    data.set(pixels.subarray(y * rect.width * 4, (y + 1) * rect.width * 4), ((rect.y + y) * width + rect.x) * 4);
  }
}

function patchBytes(patch: CapePatch): number {
  return patch.type === 'rect'
    ? patch.before.byteLength + patch.after.byteLength
    : patch.before.data.byteLength + patch.after.data.byteLength;
}

// 新しい履歴を追加する（やり直しの分を捨て、上限を超えた古いものから捨てる）
function pushPatch(state: CapeState, patch: CapePatch): Pick<CapeState, 'history' | 'historyIndex'> {
  const history = state.history.slice(0, state.historyIndex + 1);
  history.push(patch);
  let bytes = history.reduce((sum, p) => sum + patchBytes(p), 0);
  while (history.length > 1 && (history.length > CAPE_HISTORY_MAX_ENTRIES || bytes > CAPE_HISTORY_MAX_BYTES)) {
    bytes -= patchBytes(history.shift()!);
  }
  return { history, historyIndex: history.length - 1 };
}

function writePixel(cape: CapeTexture, x: number, y: number, color: RGBA | null) {
  const i = (y * cape.width + x) * 4;
  const d = cape.data;
  if (color) {
    d[i] = color.r;
    d[i + 1] = color.g;
    d[i + 2] = color.b;
    d[i + 3] = color.a;
  } else {
    d[i] = d[i + 1] = d[i + 2] = d[i + 3] = 0;
  }
}

export const useCapeStore = create<CapeState>()((set, get) => {
  // ブラシ（左上を (x, y) とする size×size の正方形）を塗る
  const stamp = (x: number, y: number, color: RGBA | null, size: number) => {
    const { cape } = get();
    const x0 = Math.max(0, x);
    const y0 = Math.max(0, y);
    const x1 = Math.min(cape.width - 1, x + size - 1);
    const y1 = Math.min(cape.height - 1, y + size - 1);
    if (x0 > x1 || y0 > y1) return false;
    for (let py = y0; py <= y1; py++) for (let px = x0; px <= x1; px++) writePixel(cape, px, py, color);
    markDirty(x0, y0, x1, y1);
    return true;
  };

  return {
    cape: createCape(),
    placing: null,
    targetHash: null,
    version: 0,
    history: [],
    historyIndex: -1,

    beginEdit: () => {
      if (editBefore) return;
      editBefore = get().cape.data.slice();
      dirty = null;
    },

    paint: (x, y, color, size = 1) => {
      if (!editBefore) get().beginEdit();
      if (stamp(x, y, color, size)) set((s) => ({ version: s.version + 1 }));
    },

    // 前の位置から線でつなぐ（速く動かしても途切れない）
    paintLine: (x0, y0, x1, y1, color, size = 1) => {
      if (!editBefore) get().beginEdit();
      const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
      let changed = false;
      for (let i = 0; i <= steps; i++) {
        const x = Math.round(x0 + ((x1 - x0) * i) / steps);
        const y = Math.round(y0 + ((y1 - y0) * i) / steps);
        changed = stamp(x, y, color, size) || changed;
      }
      if (changed) set((s) => ({ version: s.version + 1 }));
    },

    fillRect: (x0, y0, x1, y1, color) => {
      if (!editBefore) get().beginEdit();
      const left = Math.min(x0, x1);
      const top = Math.min(y0, y1);
      // 正方形でない矩形もあるので、stamp ではなく直接塗る
      const { cape } = get();
      const l = Math.max(0, left);
      const t = Math.max(0, top);
      const r = Math.min(cape.width - 1, Math.max(x0, x1));
      const b = Math.min(cape.height - 1, Math.max(y0, y1));
      if (l > r || t > b) return;
      for (let y = t; y <= b; y++) for (let x = l; x <= r; x++) writePixel(cape, x, y, color);
      markDirty(l, t, r, b);
      set((s) => ({ version: s.version + 1 }));
    },

    commitEdit: () => {
      const before = editBefore;
      const area = dirty;
      editBefore = null;
      dirty = null;
      if (!before || !area) return;
      const { cape } = get();
      const rect = { x: area.x0, y: area.y0, width: area.x1 - area.x0 + 1, height: area.y1 - area.y0 + 1 };
      const beforeRect = copyRect(before, cape.width, rect);
      const afterRect = copyRect(cape.data, cape.width, rect);
      // 同じ色で塗っただけなら履歴に残さない
      if (beforeRect.every((v, i) => v === afterRect[i])) return;
      set((s) => pushPatch(s, { type: 'rect', rect, before: beforeRect, after: afterRect }));
    },

    placeImage: (pixels, clip) => {
      get().commitEdit();
      const { cape } = get();
      const rect = {
        x: Math.max(0, clip.x),
        y: Math.max(0, clip.y),
        width: Math.min(cape.width, clip.x + clip.width) - Math.max(0, clip.x),
        height: Math.min(cape.height, clip.y + clip.height) - Math.max(0, clip.y),
      };
      if (rect.width <= 0 || rect.height <= 0) return;
      const before = copyRect(cape.data, cape.width, rect);
      compositeOver(cape, pixels, rect);
      const after = copyRect(cape.data, cape.width, rect);
      set((s) => ({ ...pushPatch(s, { type: 'rect', rect, before, after }), version: s.version + 1 }));
    },

    replaceCape: (next) => {
      get().commitEdit();
      const before = get().cape;
      set((s) => ({ ...pushPatch(s, { type: 'replace', before, after: next }), cape: next, version: s.version + 1 }));
    },

    setScale: (scale) => {
      const { cape, replaceCape } = get();
      const s = clampCapeScale(scale);
      if (s !== cape.scale) replaceCape(resizeCape(cape, s));
    },

    getPixel: (x, y) => {
      const { cape } = get();
      if (x < 0 || y < 0 || x >= cape.width || y >= cape.height) return null;
      const i = (y * cape.width + x) * 4;
      const d = cape.data;
      return { r: d[i], g: d[i + 1], b: d[i + 2], a: d[i + 3] };
    },

    undo: () => {
      get().commitEdit();
      const { history, historyIndex, cape } = get();
      if (historyIndex < 0) return;
      const patch = history[historyIndex];
      if (patch.type === 'rect') {
        pasteRect(cape.data, cape.width, patch.rect, patch.before);
        set((s) => ({ historyIndex: historyIndex - 1, version: s.version + 1 }));
      } else {
        set((s) => ({ cape: patch.before, historyIndex: historyIndex - 1, version: s.version + 1 }));
      }
    },

    startPlacing: (image, width, height, name) => {
      get().commitEdit();
      const { cape } = get();
      const outer = CAPE_REGIONS.find((r) => r.key === 'outer')!.rect;
      set({
        placing: {
          image,
          name,
          width,
          height,
          placement: fitPlacement(width, height, scaleRect(outer, cape.scale), 'contain'),
          // 小さな画像（ドット絵）はドットのまま、大きな画像はなめらかに縮小する
          smooth: width > cape.width || height > cape.height,
          keepAspect: true,
        },
      });
    },

    updatePlacing: (changes) => set((s) => (s.placing ? { placing: { ...s.placing, ...changes } } : {})),

    cancelPlacing: () => set({ placing: null }),

    setTargetHash: (hash) => {
      try {
        if (hash) localStorage.setItem(TARGET_HASH_KEY, hash);
        else localStorage.removeItem(TARGET_HASH_KEY);
      } catch {
        // 保存できない環境では、このページを開いている間だけ覚える
      }
      set({ targetHash: hash });
    },

    redo: () => {
      get().commitEdit();
      const { history, historyIndex, cape } = get();
      if (historyIndex >= history.length - 1) return;
      const patch = history[historyIndex + 1];
      if (patch.type === 'rect') {
        pasteRect(cape.data, cape.width, patch.rect, patch.after);
        set((s) => ({ historyIndex: historyIndex + 1, version: s.version + 1 }));
      } else {
        set((s) => ({ cape: patch.after, historyIndex: historyIndex + 1, version: s.version + 1 }));
      }
    },
  };
});

// 新規作成・プロジェクトを開いたとき用: 履歴を消してマントを置き換える
export function resetCape(cape: CapeTexture = createCape()) {
  editBefore = null;
  dirty = null;
  useCapeStore.setState((s) => ({ cape, placing: null, history: [], historyIndex: -1, version: s.version + 1 }));
}

// 保存されているマントを読み込み、以降の変更を IndexedDB に保存する（アプリの起動時に 1 回呼ぶ）。
// 読み込みが終わるまでは保存しない（空のマントで保存済みのマントを上書きしないように）
export function startCapePersistence(): () => void {
  let stopped = false;
  let unsubscribe = () => {};
  const saver = createCapeSaver(() => useCapeStore.getState().cape);
  const flush = () => void saver.flush();
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') flush();
  };

  useCapeStore.setState({ targetHash: readTargetHash() });
  loadStoredCape()
    .catch((error) => {
      console.error('Failed to load cape:', error);
      return null;
    })
    .then((stored) => {
      if (stopped) return;
      // 読み込み中にすでに編集されていれば、そちらを優先する
      if (stored && useCapeStore.getState().history.length === 0) resetCape(stored);
      unsubscribe = useCapeStore.subscribe((state, prev) => {
        if (state.version !== prev.version) saver.schedule();
      });
      window.addEventListener('pagehide', flush);
      document.addEventListener('visibilitychange', onVisibility);
    });

  return () => {
    stopped = true;
    unsubscribe();
    window.removeEventListener('pagehide', flush);
    document.removeEventListener('visibilitychange', onVisibility);
    flush();
  };
}
