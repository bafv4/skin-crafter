// マントの編集状態（スキンのストアとは独立）
//
// マントはレイヤーの重なり（layers。先頭が手前）で、cape はそれを合成した結果。画面・3D・書き出しは cape を見る。
// ピクセルはレイヤーの data を直接書き換え、変わった範囲だけ cape を合成し直して、version で再描画を知らせる。
//
// 元に戻す・やり直しは、操作の前後のレイヤーの一覧（ピクセルは参照だけ）と、直接書き換えた矩形の前後の
// ピクセルを記録する。data は書き換わり続けるが、必ず新しい順に戻すので、その時点の中身に戻る。
import { create } from 'zustand';
import {
  type CapeTexture,
  type Placement,
  CAPE_REGIONS,
  capeSize,
  clampCapeScale,
  createCape,
  fitPlacement,
  scaleRect,
} from '../lib/cape';
import {
  type CapeDocument,
  type CapeLayer,
  type CapeNoiseSettings,
  type Rect,
  applyLayerNoise,
  composeDocument,
  compositeLayers,
  createCapeLayer,
  documentFromCape,
  fillLayerColor,
  maxCapeLayers,
  mergeLayerData,
  nextRev,
  resizeLayers,
  splitLayerByColor,
} from '../lib/capeLayers';
import type { LayerType, RGBA } from '../types/editor';
import { createCapeSaver, loadStoredCape } from '../lib/capePersistence';

interface CapePatch {
  before: CapeDocument;
  after: CapeDocument;
  // 直接書き換えた範囲（レイヤーの追加・削除・並べ替えなどだけなら null）
  pixels: { layerId: string; rect: Rect; before: Uint8ClampedArray; after: Uint8ClampedArray } | null;
}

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
  // 表示中のレイヤーを合成した結果
  cape: CapeTexture;
  layers: CapeLayer[];
  activeLayerId: string | null;
  placing: PlacingImage | null;
  // 基本色をキャンバスから取得しているレイヤー
  colorPickLayerId: string | null;
  // Minecraft のキャッシュで差し替えるマントのファイル名（テクスチャのハッシュ）
  targetHash: string | null;
  version: number;
  history: CapePatch[];
  historyIndex: number;

  // 選択中のレイヤーへの一連の描画（ストロークや矩形）。beginEdit → paint/fillRect … → commitEdit で 1 件の履歴になる。
  // 単色モードのレイヤーでは、渡した色の代わりに基本色で描く。レイヤーが選ばれていなければ作る
  beginEdit: () => void;
  paint: (x: number, y: number, color: RGBA | null, size?: number) => void;
  paintLine: (x0: number, y0: number, x1: number, y1: number, color: RGBA | null, size?: number) => void;
  fillRect: (x0: number, y0: number, x1: number, y1: number, color: RGBA | null) => void;
  commitEdit: () => void;

  setActiveLayer: (id: string | null) => void;
  // 上限に達していて追加できなければ null
  addLayer: (init?: { name?: string; layerType?: LayerType; baseColor?: RGBA }) => string | null;
  duplicateLayer: (id: string) => string | null;
  deleteLayer: (id: string) => void;
  // index は、動かすレイヤーを除いた一覧での位置（0 = 一番手前）
  moveLayer: (id: string, index: number) => void;
  // すぐ奥のレイヤーに統合する
  mergeDown: (id: string) => void;
  // 似た色ごとのレイヤーに分ける。分けた枚数（分けられなければ 0）
  splitByColor: (id: string, threshold: number) => number;
  // commit: false なら履歴に確定しない（スライダーの操作中など。後で commitEdit を呼ぶ）
  updateLayer: (
    id: string,
    changes: Partial<Pick<CapeLayer, 'name' | 'visible' | 'opacity' | 'layerType'>>,
    options?: { commit?: boolean }
  ) => void;
  setBaseColor: (id: string, color: RGBA, options?: { commit?: boolean }) => void;
  applyNoise: (id: string, settings: CapeNoiseSettings) => void;
  resetNoise: (id: string) => void;
  startColorPick: (id: string) => void;
  endColorPick: () => void;

  // 画像（マント全体と同じ大きさの RGBA）の clip の範囲を、新しいレイヤーとして重ねる
  // （レイヤーを増やせなければ、選択中のレイヤーに描き込む）
  placeImage: (pixels: Uint8ClampedArray, clip: Placement, name?: string) => void;
  // マント全体を置き換える（読み込み・新規作成）。1 件の履歴になる
  replaceCape: (cape: CapeTexture) => void;
  // 今のレイヤーの枚数では大きすぎる倍率なら何もせず false
  setScale: (scale: number) => boolean;
  // 合成した結果の色
  getPixel: (x: number, y: number) => RGBA | null;

  undo: () => void;
  redo: () => void;

  // 画像を貼る: 外側の面に収まる位置から始め、移動・拡大縮小してから確定（placeImage）する
  startPlacing: (image: CanvasImageSource, width: number, height: number, name: string) => void;
  updatePlacing: (changes: Partial<Omit<PlacingImage, 'image' | 'width' | 'height' | 'name'>>) => void;
  cancelPlacing: () => void;

  setTargetHash: (hash: string | null) => void;
}

// 操作中の状態（ストアの外に持ち、描画のたびに set しない）。
// pixels は、ピクセルを直接書き換えているレイヤーの、書き換える前の全体と、書き換えた範囲
let edit: {
  before: CapeDocument;
  pixels: { layerId: string; before: Uint8ClampedArray; dirty: Rect | null } | null;
} | null = null;

function unionRect(a: Rect | null, b: Rect): Rect {
  if (!a) return b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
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

// 履歴 1 件が抱えるメモリ: 書き換えた範囲と、その操作で増えた・消えたレイヤーのピクセル
function patchBytes({ before, after, pixels }: CapePatch): number {
  let bytes = pixels ? pixels.before.byteLength + pixels.after.byteLength : 0;
  const a = new Set(before.layers.map((l) => l.data));
  const b = new Set(after.layers.map((l) => l.data));
  for (const data of a) if (!b.has(data)) bytes += data.byteLength;
  for (const data of b) if (!a.has(data)) bytes += data.byteLength;
  return bytes;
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

// 元の配列を変えない splice
function spliced<T>(list: readonly T[], index: number, remove: number, ...items: T[]): T[] {
  return [...list.slice(0, index), ...items, ...list.slice(index + remove)];
}

const toDocument = (s: Pick<CapeState, 'cape' | 'layers' | 'activeLayerId'>): CapeDocument => ({
  scale: s.cape.scale,
  layers: s.layers,
  activeLayerId: s.activeLayerId,
});

const initialDocument = documentFromCape(createCape());

export const useCapeStore = create<CapeState>()((set, get) => {
  const findLayer = (id: string | null) => get().layers.find((l) => l.id === id);
  const patchLayer = (id: string, changes: Partial<CapeLayer>) =>
    get().layers.map((l) => (l.id === id ? { ...l, ...changes } : l));

  // レイヤーの一覧などを変え、合成し直す（recomposite: 範囲。省略すると全体、null ならしない）
  const apply = (changes: Partial<Pick<CapeState, 'layers' | 'activeLayerId'>>, recomposite?: Rect | null) => {
    if (recomposite !== null) compositeLayers(get().cape, changes.layers ?? get().layers, recomposite);
    set((s) => ({ ...changes, version: s.version + 1 }));
  };

  // 履歴 1 件になる操作（構造の変更）
  const transact = (changes: Partial<Pick<CapeState, 'layers' | 'activeLayerId'>>) => {
    get().commitEdit();
    get().beginEdit();
    apply(changes);
    get().commitEdit();
  };

  // レイヤーのピクセルを直接書き換える準備をする
  const beginPixels = (layer: CapeLayer) => {
    if (edit?.pixels && edit.pixels.layerId !== layer.id) get().commitEdit();
    get().beginEdit();
    edit!.pixels ??= { layerId: layer.id, before: layer.data.slice(), dirty: null };
  };
  const markDirty = (rect: Rect) => {
    edit!.pixels!.dirty = unionRect(edit!.pixels!.dirty, rect);
  };

  // 描き込むレイヤー。選ばれていなければ作る（消しゴムでは作らない）
  const paintTarget = (erasing: boolean): CapeLayer | null => {
    let layer = findLayer(get().activeLayerId);
    if (!layer) {
      const { layers, cape } = get();
      if (erasing || layers.length >= maxCapeLayers(cape.scale)) return null;
      get().beginEdit();
      layer = createCapeLayer(cape.scale, { name: `レイヤー ${layers.length + 1}` });
      set({ layers: [layer, ...layers], activeLayerId: layer.id });
    }
    beginPixels(layer);
    return layer;
  };

  // 矩形（両端を含む）を塗る。塗った範囲を返す
  const fill = (layer: CapeLayer, x0: number, y0: number, x1: number, y1: number, color: RGBA | null): Rect | null => {
    const { width, height } = get().cape;
    const l = Math.max(0, x0);
    const t = Math.max(0, y0);
    const r = Math.min(width - 1, x1);
    const b = Math.min(height - 1, y1);
    if (l > r || t > b) return null;
    const c = color && layer.layerType === 'singleColor' ? layer.baseColor : color;
    const d = layer.data;
    for (let y = t; y <= b; y++) {
      const end = (y * width + r + 1) * 4;
      if (!c) {
        d.fill(0, (y * width + l) * 4, end);
        continue;
      }
      for (let i = (y * width + l) * 4; i < end; i += 4) {
        d[i] = c.r;
        d[i + 1] = c.g;
        d[i + 2] = c.b;
        d[i + 3] = c.a;
      }
    }
    const rect = { x: l, y: t, width: r - l + 1, height: b - t + 1 };
    markDirty(rect);
    return rect;
  };

  // 履歴の片側の状態にする
  const restore = (patch: CapePatch, side: 'before' | 'after', historyIndex: number) => {
    const doc = patch[side];
    let { layers } = doc;
    let area: Rect | undefined;
    if (patch.pixels) {
      const { layerId, rect } = patch.pixels;
      const layer = layers.find((l) => l.id === layerId);
      if (layer) {
        pasteRect(layer.data, capeSize(doc.scale).width, rect, patch.pixels[side]);
        layers = layers.map((l) => (l === layer ? { ...l, rev: nextRev() } : l));
      }
      // ピクセルだけの変更なら、その範囲だけ合成し直す
      if (onlyPixelsChanged(patch)) area = rect;
    }
    const { cape } = get();
    const nextCape = doc.scale === cape.scale ? cape : createCape(doc.scale);
    compositeLayers(nextCape, layers, area);
    set((s) => ({ cape: nextCape, layers, activeLayerId: doc.activeLayerId, historyIndex, version: s.version + 1 }));
  };

  return {
    cape: composeDocument(initialDocument),
    layers: initialDocument.layers,
    activeLayerId: initialDocument.activeLayerId,
    placing: null,
    colorPickLayerId: null,
    targetHash: null,
    version: 0,
    history: [],
    historyIndex: -1,

    beginEdit: () => {
      edit ??= { before: toDocument(get()), pixels: null };
    },

    paint: (x, y, color, size = 1) => {
      const layer = paintTarget(color === null);
      const rect = layer && fill(layer, x, y, x + size - 1, y + size - 1, color);
      if (rect) apply({}, rect);
    },

    // 前の位置から線でつなぐ（速く動かしても途切れない）
    paintLine: (x0, y0, x1, y1, color, size = 1) => {
      const layer = paintTarget(color === null);
      if (!layer) return;
      const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
      let area: Rect | null = null;
      for (let i = 0; i <= steps; i++) {
        const x = Math.round(x0 + ((x1 - x0) * i) / steps);
        const y = Math.round(y0 + ((y1 - y0) * i) / steps);
        const rect = fill(layer, x, y, x + size - 1, y + size - 1, color);
        if (rect) area = unionRect(area, rect);
      }
      if (area) apply({}, area);
    },

    fillRect: (x0, y0, x1, y1, color) => {
      const layer = paintTarget(color === null);
      const rect = layer && fill(layer, Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1), color);
      if (rect) apply({}, rect);
    },

    commitEdit: () => {
      const current = edit;
      edit = null;
      if (!current) return;
      const { width } = get().cape;
      let pixels: CapePatch['pixels'] = null;
      const layer = current.pixels?.dirty ? findLayer(current.pixels.layerId) : undefined;
      if (current.pixels?.dirty && layer) {
        const rect = current.pixels.dirty;
        const before = copyRect(current.pixels.before, width, rect);
        const after = copyRect(layer.data, width, rect);
        // 同じ色で塗っただけなら変更とみなさない
        if (before.some((v, i) => v !== after[i])) {
          pixels = { layerId: layer.id, rect, before, after };
          set({ layers: patchLayer(layer.id, { rev: nextRev() }) });
        }
      }
      const after = toDocument(get());
      if (!pixels && after.layers === current.before.layers) return;
      set((s) => pushPatch(s, { before: current.before, after, pixels }));
    },

    // 選択だけの変更は履歴に残さない
    setActiveLayer: (id) => {
      get().commitEdit();
      set({ activeLayerId: id });
    },

    addLayer: (init = {}) => {
      const { layers, cape, activeLayerId } = get();
      if (layers.length >= maxCapeLayers(cape.scale)) return null;
      const layer = createCapeLayer(cape.scale, { name: `レイヤー ${layers.length + 1}`, ...init });
      // 選択中のレイヤーのすぐ手前に入れる
      const at = Math.max(0, layers.findIndex((l) => l.id === activeLayerId));
      transact({ layers: spliced(layers, at, 0, layer), activeLayerId: layer.id });
      return layer.id;
    },

    duplicateLayer: (id) => {
      get().commitEdit();
      const { layers, cape } = get();
      const index = layers.findIndex((l) => l.id === id);
      if (index === -1 || layers.length >= maxCapeLayers(cape.scale)) return null;
      const { id: _id, rev: _rev, ...source } = layers[index];
      const copy = createCapeLayer(cape.scale, { ...source, name: `${source.name} のコピー`, data: source.data.slice() });
      transact({ layers: spliced(layers, index, 0, copy), activeLayerId: copy.id });
      return copy.id;
    },

    deleteLayer: (id) => {
      get().commitEdit();
      const { layers, activeLayerId } = get();
      const index = layers.findIndex((l) => l.id === id);
      if (index === -1) return;
      const rest = spliced(layers, index, 1);
      const neighbor = rest[Math.min(index, rest.length - 1)]?.id ?? null;
      transact({ layers: rest, activeLayerId: activeLayerId === id ? neighbor : activeLayerId });
    },

    moveLayer: (id, index) => {
      get().commitEdit();
      const { layers } = get();
      const layer = findLayer(id);
      if (!layer) return;
      const next = layers.filter((l) => l !== layer);
      next.splice(Math.max(0, Math.min(next.length, index)), 0, layer);
      if (next.some((l, i) => l !== layers[i])) transact({ layers: next });
    },

    mergeDown: (id) => {
      get().commitEdit();
      const { layers, cape } = get();
      const index = layers.findIndex((l) => l.id === id);
      const front = layers[index];
      const back = layers[index + 1];
      // 非表示のレイヤーを混ぜると見た目が変わるので、どちらも表示しているときだけ
      if (!front || !back || !front.visible || !back.visible) return;
      const sameColor = front.layerType === 'singleColor' && back.layerType === 'singleColor'
        && (['r', 'g', 'b', 'a'] as const).every((c) => front.baseColor[c] === back.baseColor[c]);
      const merged: CapeLayer = {
        ...back,
        data: mergeLayerData(front, back, cape.scale),
        rev: nextRev(),
        opacity: 100,
        layerType: sameColor ? 'singleColor' : 'direct',
      };
      transact({ layers: spliced(layers, index, 2, merged), activeLayerId: merged.id });
    },

    splitByColor: (id, threshold) => {
      get().commitEdit();
      const { layers, cape } = get();
      const index = layers.findIndex((l) => l.id === id);
      if (index === -1) return 0;
      const room = maxCapeLayers(cape.scale) - layers.length + 1;
      const pieces = splitLayerByColor(layers[index], cape.scale, threshold, Math.min(16, room));
      if (pieces.length === 0) return 0;
      transact({ layers: spliced(layers, index, 1, ...pieces), activeLayerId: pieces[0].id });
      return pieces.length;
    },

    updateLayer: (id, changes, { commit = true } = {}) => {
      const layer = findLayer(id);
      if (!layer) return;
      get().beginEdit();
      const next = { ...changes };
      if (next.opacity !== undefined) next.opacity = Math.max(0, Math.min(100, next.opacity));
      if ((Object.keys(next) as (keyof typeof next)[]).some((key) => next[key] !== layer[key])) {
        apply({ layers: patchLayer(id, next) }, 'visible' in next || 'opacity' in next ? undefined : null);
      }
      if (commit) get().commitEdit();
    },

    setBaseColor: (id, color, { commit = true } = {}) => {
      const layer = findLayer(id);
      if (!layer) return;
      let rect: Rect | null = null;
      if (layer.layerType === 'singleColor') {
        beginPixels(layer);
        rect = fillLayerColor(layer.data, get().cape.scale, color);
        if (rect) markDirty(rect);
      } else {
        get().beginEdit();
      }
      apply({ layers: patchLayer(id, { baseColor: { ...color } }) }, rect);
      if (commit) get().commitEdit();
    },

    applyNoise: (id, settings) => {
      get().commitEdit();
      const layer = findLayer(id);
      if (!layer || layer.layerType !== 'singleColor') return;
      beginPixels(layer);
      const rect = applyLayerNoise(layer.data, get().cape.scale, layer.baseColor, settings);
      if (rect) markDirty(rect);
      apply({ layers: patchLayer(id, { noiseSettings: { ...settings } }) }, rect);
      get().commitEdit();
    },

    resetNoise: (id) => {
      get().commitEdit();
      const layer = findLayer(id);
      if (!layer) return;
      beginPixels(layer);
      const rect = fillLayerColor(layer.data, get().cape.scale, layer.baseColor);
      if (rect) markDirty(rect);
      apply({ layers: patchLayer(id, { noiseSettings: { brightness: 0, hue: 0 } }) }, rect);
      get().commitEdit();
    },

    startColorPick: (id) => {
      get().commitEdit();
      set({ colorPickLayerId: id });
    },
    endColorPick: () => set({ colorPickLayerId: null }),

    placeImage: (pixels, clip, name = '画像') => {
      get().commitEdit();
      const { cape, layers, activeLayerId } = get();
      const rect = {
        x: Math.max(0, clip.x),
        y: Math.max(0, clip.y),
        width: Math.min(cape.width, clip.x + clip.width) - Math.max(0, clip.x),
        height: Math.min(cape.height, clip.y + clip.height) - Math.max(0, clip.y),
      };
      if (rect.width <= 0 || rect.height <= 0) return;
      const image = createCapeLayer(cape.scale, { name });
      pasteRect(image.data, cape.width, rect, copyRect(pixels, cape.width, rect));
      if (layers.length < maxCapeLayers(cape.scale)) {
        const at = Math.max(0, layers.findIndex((l) => l.id === activeLayerId));
        transact({ layers: spliced(layers, at, 0, image), activeLayerId: image.id });
        return;
      }
      const target = findLayer(activeLayerId) ?? layers[0];
      transact({
        layers: patchLayer(target.id, {
          data: mergeLayerData(image, { ...target, opacity: 100 }, cape.scale),
          rev: nextRev(),
          layerType: 'direct',
        }),
      });
    },

    replaceCape: (next) => {
      get().commitEdit();
      const before = toDocument(get());
      const after = documentFromCape(next);
      set((s) => ({
        ...pushPatch(s, { before, after, pixels: null }),
        cape: composeDocument(after),
        layers: after.layers,
        activeLayerId: after.activeLayerId,
        version: s.version + 1,
      }));
    },

    setScale: (scale) => {
      get().commitEdit();
      const { cape, layers } = get();
      const next = clampCapeScale(scale);
      if (next === cape.scale) return true;
      if (layers.length > maxCapeLayers(next)) return false;
      const before = toDocument(get());
      const after = { ...before, scale: next, layers: resizeLayers(layers, cape.scale, next) };
      set((s) => ({
        ...pushPatch(s, { before, after, pixels: null }),
        cape: composeDocument(after),
        layers: after.layers,
        version: s.version + 1,
      }));
      return true;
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
      const { history, historyIndex } = get();
      if (historyIndex >= 0) restore(history[historyIndex], 'before', historyIndex - 1);
    },

    redo: () => {
      get().commitEdit();
      const { history, historyIndex } = get();
      if (historyIndex < history.length - 1) restore(history[historyIndex + 1], 'after', historyIndex + 1);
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

  };
});

// 並び・枚数・表示・不透明度が同じで、ピクセルだけが変わったか
function onlyPixelsChanged({ before, after }: CapePatch): boolean {
  return before.scale === after.scale && before.layers.length === after.layers.length
    && before.layers.every((l, i) => {
      const other = after.layers[i];
      return l.id === other.id && l.data === other.data && l.visible === other.visible && l.opacity === other.opacity;
    });
}

export function getCapeDocument(): CapeDocument {
  return toDocument(useCapeStore.getState());
}

// 起動時の復元・プロジェクトを開いたとき用: 履歴を消してマントを置き換える
export function resetCapeDocument(doc: CapeDocument) {
  edit = null;
  useCapeStore.setState((s) => ({
    cape: composeDocument(doc),
    layers: doc.layers,
    activeLayerId: doc.activeLayerId,
    placing: null,
    colorPickLayerId: null,
    history: [],
    historyIndex: -1,
    version: s.version + 1,
  }));
}

export function resetCape(cape: CapeTexture = createCape()) {
  resetCapeDocument(documentFromCape(cape));
}

// 保存されているマントを読み込み、以降の変更を IndexedDB に保存する（アプリの起動時に 1 回呼ぶ）。
// 読み込みが終わるまでは保存しない（空のマントで保存済みのマントを上書きしないように）
export function startCapePersistence(): () => void {
  let stopped = false;
  let unsubscribe = () => {};
  const saver = createCapeSaver(getCapeDocument);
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
      if (stored && useCapeStore.getState().history.length === 0) resetCapeDocument(stored);
      unsubscribe = useCapeStore.subscribe((state, prev) => {
        // 描画の確定（commitEdit）は version を進めず layers だけを変えるので、両方を見る
        if (state.version !== prev.version || state.layers !== prev.layers || state.activeLayerId !== prev.activeLayerId) {
          saver.schedule();
        }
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
