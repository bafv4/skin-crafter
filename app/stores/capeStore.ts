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
  type Rect,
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
  applyLayerNoise,
  composeDocument,
  compositeLayers,
  createCapeLayer,
  documentFromCape,
  fillLayerColor,
  maxCapeLayers,
  resizeLayers,
  splitLayerByColor,
  touchPixels,
} from '../lib/capeLayers';
import { rgbaEqual } from '../lib/layerComposite';
import type { RGBA } from '../types/editor';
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
  addLayer: (init?: Partial<CapeLayer>) => string | null;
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

  // 状態を doc にする。重なり方が変わらなければ dirty（ピクセルを書き換えた範囲）だけ、変わったら全体を合成し直す。
  // 見た目が変わらない変更（名前など）では version を進めない（再描画しない）
  const install = (doc: CapeDocument, dirty: Rect | null = null) => {
    const { cape, layers } = get();
    const sameScale = doc.scale === cape.scale;
    const area = sameScale && sameStack(layers, doc.layers) ? dirty : undefined;
    const nextCape = sameScale ? cape : createCape(doc.scale);
    if (area !== null) compositeLayers(nextCape, doc.layers, area);
    set((s) => ({
      cape: nextCape,
      layers: doc.layers,
      activeLayerId: doc.activeLayerId,
      version: area === null ? s.version : s.version + 1,
    }));
  };
  const apply = (changes: Partial<CapeDocument>, dirty: Rect | null = null) =>
    install({ ...toDocument(get()), ...changes }, dirty);

  // 履歴 1 件になる操作。描画の途中なら先に確定し、その後の状態を update に渡す（null を返せば何もしない）
  const transact = (update: (doc: CapeDocument) => Partial<CapeDocument> | null) => {
    get().commitEdit();
    const changes = update(toDocument(get()));
    if (!changes) return;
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
  const markDirty = (layer: CapeLayer, rect: Rect) => {
    touchPixels(layer.data);
    edit!.pixels!.dirty = unionRect(edit!.pixels!.dirty, rect);
  };

  // レイヤー全体のピクセルを塗り替え、設定も変える（recolor は塗り替えた範囲を返す）
  const recolorLayer = (layer: CapeLayer, changes: Partial<CapeLayer>, recolor: () => Rect | null) => {
    beginPixels(layer);
    const rect = recolor();
    if (rect) markDirty(layer, rect);
    apply({ layers: patchLayer(layer.id, changes) }, rect);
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
    markDirty(layer, rect);
    return rect;
  };

  // 履歴の片側の状態にする
  const restore = (patch: CapePatch, side: 'before' | 'after', historyIndex: number) => {
    const { [side]: doc, pixels } = patch;
    const layer = pixels && doc.layers.find((l) => l.id === pixels.layerId);
    if (layer) {
      pasteRect(layer.data, capeSize(doc.scale).width, pixels.rect, pixels[side]);
      touchPixels(layer.data);
    }
    install(doc, pixels?.rect);
    set({ historyIndex });
  };

  return {
    cape: composeDocument(initialDocument),
    layers: initialDocument.layers,
    activeLayerId: initialDocument.activeLayerId,
    placing: null,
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
      let id: string | null = null;
      transact(({ scale, layers, activeLayerId }) => {
        if (layers.length >= maxCapeLayers(scale)) return null;
        const layer = createCapeLayer(scale, { name: `レイヤー ${layers.length + 1}`, ...init });
        id = layer.id;
        // 選択中のレイヤーのすぐ手前に入れる
        const at = Math.max(0, layers.findIndex((l) => l.id === activeLayerId));
        return { layers: spliced(layers, at, 0, layer), activeLayerId: id };
      });
      return id;
    },

    duplicateLayer: (id) => {
      let copyId: string | null = null;
      transact(({ scale, layers }) => {
        const index = layers.findIndex((l) => l.id === id);
        if (index === -1 || layers.length >= maxCapeLayers(scale)) return null;
        const { id: _id, ...source } = layers[index];
        const copy = createCapeLayer(scale, { ...source, name: `${source.name} のコピー`, data: source.data.slice() });
        copyId = copy.id;
        return { layers: spliced(layers, index, 0, copy), activeLayerId: copyId };
      });
      return copyId;
    },

    deleteLayer: (id) =>
      transact(({ layers, activeLayerId }) => {
        const index = layers.findIndex((l) => l.id === id);
        if (index === -1) return null;
        const rest = spliced(layers, index, 1);
        const neighbor = rest[Math.min(index, rest.length - 1)]?.id ?? null;
        return { layers: rest, activeLayerId: activeLayerId === id ? neighbor : activeLayerId };
      }),

    moveLayer: (id, index) =>
      transact(({ layers }) => {
        const from = layers.findIndex((l) => l.id === id);
        if (from === -1) return null;
        const rest = spliced(layers, from, 1);
        const to = Math.max(0, Math.min(rest.length, index));
        return to === from ? null : { layers: spliced(rest, to, 0, layers[from]) };
      }),

    mergeDown: (id) =>
      transact(({ scale, layers }) => {
        const index = layers.findIndex((l) => l.id === id);
        const front = layers[index];
        const back = layers[index + 1];
        // 非表示のレイヤーを混ぜると見た目が変わるので、どちらも表示しているときだけ
        if (!front || !back || !front.visible || !back.visible) return null;
        const sameColor = front.layerType === 'singleColor' && back.layerType === 'singleColor'
          && rgbaEqual(front.baseColor, back.baseColor);
        const merged: CapeLayer = {
          ...back,
          data: composeDocument({ scale, layers: [front, back] }).data,
          opacity: 100,
          layerType: sameColor ? 'singleColor' : 'direct',
        };
        return { layers: spliced(layers, index, 2, merged), activeLayerId: merged.id };
      }),

    splitByColor: (id, threshold) => {
      let count = 0;
      transact(({ scale, layers }) => {
        const index = layers.findIndex((l) => l.id === id);
        if (index === -1) return null;
        const room = maxCapeLayers(scale) - layers.length + 1;
        const pieces = splitLayerByColor(layers[index], scale, threshold, Math.min(16, room));
        count = pieces.length;
        return count === 0 ? null : { layers: spliced(layers, index, 1, ...pieces), activeLayerId: pieces[0].id };
      });
      return count;
    },

    updateLayer: (id, changes, { commit = true } = {}) => {
      const layer = findLayer(id);
      if (!layer) return;
      get().beginEdit();
      const next = { ...changes };
      if (next.opacity !== undefined) next.opacity = Math.max(0, Math.min(100, next.opacity));
      if ((Object.keys(next) as (keyof typeof next)[]).some((key) => next[key] !== layer[key])) {
        apply({ layers: patchLayer(id, next) });
      }
      if (commit) get().commitEdit();
    },

    setBaseColor: (id, color, { commit = true } = {}) => {
      const layer = findLayer(id);
      if (!layer) return;
      const changes = { baseColor: { ...color } };
      if (layer.layerType === 'singleColor') {
        recolorLayer(layer, changes, () => fillLayerColor(layer.data, get().cape.scale, color));
      } else {
        get().beginEdit();
        apply({ layers: patchLayer(id, changes) });
      }
      if (commit) get().commitEdit();
    },

    applyNoise: (id, settings) => {
      get().commitEdit();
      const layer = findLayer(id);
      if (!layer || layer.layerType !== 'singleColor') return;
      recolorLayer(layer, { noiseSettings: { ...settings } }, () =>
        applyLayerNoise(layer.data, get().cape.scale, layer.baseColor, settings)
      );
      get().commitEdit();
    },

    resetNoise: (id) => {
      get().commitEdit();
      const layer = findLayer(id);
      if (!layer) return;
      recolorLayer(layer, { noiseSettings: { brightness: 0, hue: 0 } }, () =>
        fillLayerColor(layer.data, get().cape.scale, layer.baseColor)
      );
      get().commitEdit();
    },

    placeImage: (pixels, clip, name = '画像') => {
      const { width, height, scale } = get().cape;
      const x0 = Math.max(0, clip.x);
      const x1 = Math.min(width, clip.x + clip.width);
      const y0 = Math.max(0, clip.y);
      const y1 = Math.min(height, clip.y + clip.height);
      if (x0 >= x1 || y0 >= y1) return;
      const image = createCapeLayer(scale, { name });
      for (let y = y0; y < y1; y++) {
        image.data.set(pixels.subarray((y * width + x0) * 4, (y * width + x1) * 4), (y * width + x0) * 4);
      }
      if (get().addLayer(image)) return;
      transact(({ layers, activeLayerId }) => {
        const target = findLayer(activeLayerId) ?? layers[0];
        const { data } = composeDocument({ scale, layers: [image, { ...target, visible: true, opacity: 100 }] });
        return { layers: patchLayer(target.id, { data, layerType: 'direct' }) };
      });
    },

    replaceCape: (next) => transact(() => documentFromCape(next)),

    setScale: (scale) => {
      const next = clampCapeScale(scale);
      if (get().layers.length > maxCapeLayers(next)) return false;
      transact((doc) =>
        next === doc.scale ? null : { scale: next, layers: resizeLayers(doc.layers, doc.scale, next) }
      );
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

// 重なり方（並び・ピクセルの配列・表示・不透明度）が同じか。同じなら合成結果は変わらない
function sameStack(a: readonly CapeLayer[], b: readonly CapeLayer[]): boolean {
  return a === b || (a.length === b.length && a.every((l, i) => {
    const other = b[i];
    return l.data === other.data && l.visible === other.visible && l.opacity === other.opacity;
  }));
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
        // version は見た目が変わったときだけ進むので、名前などの変更のために layers も見る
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
