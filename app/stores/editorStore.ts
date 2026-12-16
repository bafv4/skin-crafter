import { create } from 'zustand';
import { persist, type PersistStorage, type StorageValue } from 'zustand/middleware';
import {
  type Layer,
  type LayerGroup,
  type LayerType,
  type ToolType,
  type EditorMode,
  type ModelType,
  type ThemeType,
  type HistoryEntry,
  type PixelChange,
  type LayerChange,
  type LayerGroupChange,
  type RGBA,
  type PaletteColor,
  type CanvasBackground,
  DEFAULT_CANVAS_BACKGROUND,
  type MaterialType,
  type LayerPixels,
  SKIN_WIDTH,
  SKIN_HEIGHT,
  MAX_HISTORY,
  generateId,
} from '../types/editor';
import { computeLayerComposite, rgbaEqual } from '../lib/layerComposite';
import {
  generateLayersFromImageData,
  mergeSimilarLayers,
  mergeLayers,
  splitLayerByColor,
  splitLayerBySelection,
  blendBorderPixels,
  COLOR_THRESHOLD_PRESETS,
  type ColorThresholdPreset,
} from '../lib/layerGenerator';
import { getPixelEngine } from '../lib/pixelEngine';

// Helper: Create empty layer pixels (64x64 grid of null)
function createEmptyLayerPixels(): LayerPixels {
  const pixels: LayerPixels = [];
  for (let y = 0; y < SKIN_HEIGHT; y++) {
    pixels[y] = [];
    for (let x = 0; x < SKIN_WIDTH; x++) {
      pixels[y][x] = null;
    }
  }
  return pixels;
}

// Helper: Clone layer pixels (deep copy)
function cloneLayerPixels(pixels: LayerPixels): LayerPixels {
  return pixels.map(row => row.map(p => p ? { ...p } : null));
}

// Helper: Convert LayerPixels to Uint8ClampedArray for PixelEngine
function layerPixelsToUint8(pixels: LayerPixels): Uint8ClampedArray {
  const data = new Uint8ClampedArray(SKIN_WIDTH * SKIN_HEIGHT * 4);
  for (let y = 0; y < SKIN_HEIGHT; y++) {
    for (let x = 0; x < SKIN_WIDTH; x++) {
      const pixel = pixels[y]?.[x];
      const i = (y * SKIN_WIDTH + x) * 4;
      if (pixel) {
        data[i] = pixel.r;
        data[i + 1] = pixel.g;
        data[i + 2] = pixel.b;
        data[i + 3] = pixel.a;
      }
    }
  }
  return data;
}

// Helper: Convert Uint8ClampedArray to LayerPixels
function uint8ToLayerPixels(data: Uint8ClampedArray): LayerPixels {
  const pixels: LayerPixels = createEmptyLayerPixels();
  for (let y = 0; y < SKIN_HEIGHT; y++) {
    for (let x = 0; x < SKIN_WIDTH; x++) {
      const i = (y * SKIN_WIDTH + x) * 4;
      const a = data[i + 3];
      if (a > 0) {
        pixels[y][x] = {
          r: data[i],
          g: data[i + 1],
          b: data[i + 2],
          a
        };
      }
    }
  }
  return pixels;
}

interface EditorState {
  // Canvas data - layers now contain their own pixels
  layers: Layer[];
  layerGroups: LayerGroup[];

  // Composite cache (computed from layers)
  compositeCache: RGBA[][] | null;

  // Selection state
  activeLayerId: string | null;
  activeTool: ToolType;
  // スポイトで色を取得した後に戻るツール
  previousTool: ToolType;
  // レイヤー設定の「基本色」をキャンバスから取得中の対象レイヤー（取得中でなければ null）
  layerColorPickTarget: string | null;
  highlightedLayerId: string | null;

  // Direct drawing color
  drawingColor: RGBA;

  // 編集対象（スキンかマントか）。保存しない
  editorMode: EditorMode;

  // Settings
  modelType: ModelType;
  showLayer2: boolean;
  canvasBackground: CanvasBackground;
  preservePixels: boolean;
  theme: ThemeType;

  // History
  history: HistoryEntry[];
  historyIndex: number;

  // Preview update version
  previewVersion: number;

  // Color palette
  palette: PaletteColor[];

  // Actions
  setPixel: (x: number, y: number, color: RGBA | null) => void;
  setPixelRect: (x1: number, y1: number, x2: number, y2: number, color: RGBA | null) => void;
  commitDrawing: () => void;
  setActiveTool: (tool: ToolType) => void;
  // スポイトで取得した色を反映し、直前のツールに戻す
  // （レイヤー基本色の取得中ならその基本色に、そうでなければ描画カラーに反映）
  applyPickedColor: (color: RGBA) => void;
  // レイヤー基本色の取得（対象レイヤー付きのスポイト）を開始・キャンセル
  startLayerColorPick: (layerId: string) => void;
  endLayerColorPick: () => void;
  setActiveLayer: (layerId: string | null) => void;
  setHighlightedLayer: (layerId: string | null) => void;
  setDrawingColor: (color: RGBA) => void;

  // Composite getter
  getComposite: () => RGBA[][];

  // Layer actions
  createLayer: (name: string, color: RGBA, layerType?: LayerType) => string;
  updateLayerColor: (layerId: string, color: RGBA) => void;
  updateLayerName: (layerId: string, name: string) => void;
  updateLayerType: (layerId: string, layerType: LayerType) => void;
  updateLayerOpacity: (layerId: string, opacity: number) => void;
  toggleLayerVisibility: (layerId: string) => void;
  deleteLayer: (layerId: string) => void;
  applyNoise: (layerId: string, brightness: number, hue: number, brightnessDirection?: 'both' | 'positive' | 'negative', hueDirection?: 'both' | 'positive' | 'negative', material?: MaterialType) => void;
  resetNoise: (layerId: string) => void;
  reorderLayer: (layerId: string, newOrder: number, newGroupId: string | null) => void;
  duplicateLayer: (layerId: string) => string | null;

  // Layer group actions
  createLayerGroup: (name: string) => string;
  updateLayerGroupName: (groupId: string, name: string) => void;
  deleteLayerGroup: (groupId: string) => void;
  toggleLayerGroupCollapsed: (groupId: string) => void;
  toggleLayerGroupVisibility: (groupId: string) => void;
  reorderLayerGroup: (groupId: string, newOrder: number) => void;
  moveLayerToGroup: (layerId: string, groupId: string | null) => void;

  setEditorMode: (mode: EditorMode) => void;

  // Settings actions
  setModelType: (type: ModelType) => void;
  toggleLayer2: () => void;
  togglePreservePixels: () => void;
  setTheme: (theme: ThemeType) => void;
  setCanvasBackground: (background: CanvasBackground) => void;

  // History actions
  undo: () => void;
  redo: () => void;
  saveToHistory: () => void;
  // apply 内の変更（ドラッグでの並べ替えなど、複数のアクションにまたがる操作）を 1 件の履歴として記録する
  recordHistory: (apply: () => void) => void;

  // File actions
  loadFromImageData: (imageData: ImageData) => void;
  // プロジェクトを開く（JSON 読み込み）。前のプロジェクトの元に戻す履歴は破棄する
  loadProject: (project: { layers: Layer[]; layerGroups: LayerGroup[]; palette: PaletteColor[] }) => void;
  generateLayers: (options?: { threshold?: ColorThresholdPreset; thresholdValue?: number; applyNoise?: boolean }) => void;
  mergeLayersById: (sourceLayerId: string, targetLayerId: string) => void;
  mergeSimilarLayersAction: (options?: { threshold?: ColorThresholdPreset; thresholdValue?: number; applyNoise?: boolean }) => void;
  splitLayerByColorAction: (layerId: string, options?: { threshold?: ColorThresholdPreset; thresholdValue?: number; applyNoise?: boolean }) => void;
  splitLayerBySelectionAction: (layerId: string, selectedPixels: { x: number; y: number }[]) => string | null;
  blendBordersAction: (blendStrength?: number, layerId?: string) => void;
  getImageData: () => ImageData;
  reset: () => void;

  // Palette actions
  addToPalette: (color: RGBA, name?: string) => string;
  removeFromPalette: (id: string) => void;
  updatePaletteColor: (id: string, color: RGBA) => void;
  renamePaletteColor: (id: string, name: string) => void;
  clearPalette: () => void;
}

// Helper to deep clone a layer (including pixels)
function cloneLayer(layer: Layer): Layer {
  return {
    ...layer,
    baseColor: { ...layer.baseColor },
    noiseSettings: { ...layer.noiseSettings },
    pixels: cloneLayerPixels(layer.pixels),
  };
}

// Helper to deep clone layers
function cloneLayers(layers: Layer[]): Layer[] {
  return layers.map(cloneLayer);
}

// Clone layer metadata only (no pixel data) — for history entries where pixels are tracked separately
function cloneLayerMetadata(layer: Layer): Layer {
  return {
    ...layer,
    baseColor: { ...layer.baseColor },
    noiseSettings: { ...layer.noiseSettings },
    pixels: [],
  };
}

// Helper to deep clone layer groups
function cloneLayerGroups(groups: LayerGroup[]): LayerGroup[] {
  return groups.map((group) => ({ ...group }));
}

// 履歴の「更新」を適用する: from → to で変わった項目だけを to の値にし、それ以外は現在の値を保つ。
// 名前・不透明度など履歴に記録されない変更を、元に戻す・やり直しで巻き戻さないため
function applyChangedFields<T extends object>(current: T, from: T, to: T, skip: readonly (keyof T)[] = []): T {
  const result = { ...current };
  const keys = new Set([...Object.keys(from), ...Object.keys(to)] as (keyof T)[]);
  for (const key of keys) {
    if (skip.includes(key)) continue;
    const next = to[key];
    if (JSON.stringify(from[key]) !== JSON.stringify(next)) {
      result[key] = (next !== null && typeof next === 'object' ? { ...next } : next) as T[keyof T];
    }
  }
  return result;
}

// 存在しないグループに属するレイヤーをグループなしにする。
// パネルからのグループの作成・削除は履歴に残るが、履歴を通さずにグループを消す経路（deleteLayerGroup の
// 直接呼び出しなど）もあるため、元に戻す・やり直しで削除済みのグループに属するレイヤーが戻ることがある
// （そのままだとレイヤー一覧に表示されず操作できない）
function withoutMissingGroups(layers: Layer[], layerGroups: LayerGroup[]): Layer[] {
  const groupIds = new Set(layerGroups.map((g) => g.id));
  return layers.map((l) => (l.groupId && !groupIds.has(l.groupId) ? { ...l, groupId: null } : l));
}

// 元に戻す・やり直しの後に選択するレイヤー: 履歴に記録した選択が存在すればそれ、
// なければ現在の選択（存在すれば）、どちらもなければ未選択
function pickActiveLayerId(
  recorded: string | null | undefined,
  current: string | null,
  layers: Layer[]
): string | null {
  const exists = (id: string | null | undefined): id is string => !!id && layers.some((l) => l.id === id);
  if (exists(recorded)) return recorded;
  if (exists(current)) return current;
  return null;
}

// getComposite のキャッシュ（compositeCache）を計算したときのレイヤー・グループ
let compositeSource: { layers: Layer[]; layerGroups: LayerGroup[] } | null = null;

// Snapshot of state before changes (for diff calculation)
let snapshotLayers: Layer[] | null = null;
let snapshotLayerGroups: LayerGroup[] | null = null;
let snapshotActiveLayerId: string | null = null;

// Take a snapshot of current state before making changes
function takeSnapshot(layers: Layer[], layerGroups: LayerGroup[], activeLayerId: string | null) {
  snapshotActiveLayerId = activeLayerId;
  snapshotLayers = cloneLayers(layers);
  snapshotLayerGroups = cloneLayerGroups(layerGroups);
}

// まだスナップショットがなければ取る（一連の変更の最初だけ撮り、確定時に 1 件の履歴にする）
function ensureSnapshot(layers: Layer[], layerGroups: LayerGroup[], activeLayerId: string | null) {
  if (!snapshotLayers) takeSnapshot(layers, layerGroups, activeLayerId);
}

// Calculate diff between snapshot and current state
function calculateDiff(
  currentLayers: Layer[],
  currentLayerGroups: LayerGroup[]
): HistoryEntry | null {
  if (!snapshotLayers || !snapshotLayerGroups) {
    return null;
  }

  const pixelChanges: PixelChange[] = [];
  const layerChanges: LayerChange[] = [];
  const layerGroupChanges: LayerGroupChange[] = [];

  // Build maps for comparison
  const oldLayerMap = new Map(snapshotLayers.map(l => [l.id, l]));
  const newLayerMap = new Map(currentLayers.map(l => [l.id, l]));

  // Calculate pixel changes for existing layers
  for (const oldLayer of snapshotLayers) {
    const newLayer = newLayerMap.get(oldLayer.id);
    if (newLayer) {
      // Compare pixels
      for (let y = 0; y < SKIN_HEIGHT; y++) {
        for (let x = 0; x < SKIN_WIDTH; x++) {
          const oldPixel = oldLayer.pixels[y]?.[x] ?? null;
          const newPixel = newLayer.pixels[y]?.[x] ?? null;
          if (!rgbaEqual(oldPixel, newPixel)) {
            pixelChanges.push({
              layerId: oldLayer.id,
              x,
              y,
              oldPixel: oldPixel ? { ...oldPixel } : null,
              newPixel: newPixel ? { ...newPixel } : null,
            });
          }
        }
      }
    }
  }

  // Find removed and updated layers (metadata only, pixels handled above)
  for (const oldLayer of snapshotLayers) {
    const newLayer = newLayerMap.get(oldLayer.id);
    if (!newLayer) {
      layerChanges.push({ type: 'remove', layerId: oldLayer.id, oldLayer: cloneLayer(oldLayer) });
    } else if (
      oldLayer.name !== newLayer.name ||
      oldLayer.baseColor.r !== newLayer.baseColor.r ||
      oldLayer.baseColor.g !== newLayer.baseColor.g ||
      oldLayer.baseColor.b !== newLayer.baseColor.b ||
      oldLayer.baseColor.a !== newLayer.baseColor.a ||
      oldLayer.noiseSettings.brightness !== newLayer.noiseSettings.brightness ||
      oldLayer.noiseSettings.hue !== newLayer.noiseSettings.hue ||
      oldLayer.noiseSettings.material !== newLayer.noiseSettings.material ||
      oldLayer.groupId !== newLayer.groupId ||
      oldLayer.order !== newLayer.order ||
      oldLayer.layerType !== newLayer.layerType ||
      oldLayer.visible !== newLayer.visible ||
      oldLayer.opacity !== newLayer.opacity
    ) {
      layerChanges.push({ type: 'update', layerId: oldLayer.id, oldLayer: cloneLayerMetadata(oldLayer), newLayer: cloneLayerMetadata(newLayer) });
    }
  }

  // Find added layers
  for (const newLayer of currentLayers) {
    if (!oldLayerMap.has(newLayer.id)) {
      layerChanges.push({ type: 'add', layerId: newLayer.id, newLayer: cloneLayer(newLayer) });
    }
  }

  // Calculate layer group changes
  const oldGroupMap = new Map(snapshotLayerGroups.map(g => [g.id, g]));
  const newGroupMap = new Map(currentLayerGroups.map(g => [g.id, g]));

  for (const oldGroup of snapshotLayerGroups) {
    const newGroup = newGroupMap.get(oldGroup.id);
    if (!newGroup) {
      layerGroupChanges.push({ type: 'remove', groupId: oldGroup.id, oldGroup: { ...oldGroup } });
    } else if (
      oldGroup.name !== newGroup.name ||
      oldGroup.collapsed !== newGroup.collapsed ||
      oldGroup.order !== newGroup.order ||
      oldGroup.visible !== newGroup.visible
    ) {
      layerGroupChanges.push({ type: 'update', groupId: oldGroup.id, oldGroup: { ...oldGroup }, newGroup: { ...newGroup } });
    }
  }

  for (const newGroup of currentLayerGroups) {
    if (!oldGroupMap.has(newGroup.id)) {
      layerGroupChanges.push({ type: 'add', groupId: newGroup.id, newGroup: { ...newGroup } });
    }
  }

  if (pixelChanges.length === 0 && layerChanges.length === 0 && layerGroupChanges.length === 0) {
    return null;
  }

  return { pixelChanges, layerChanges, layerGroupChanges };
}

// Clear snapshot after saving to history
function clearSnapshot() {
  snapshotLayers = null;
  snapshotLayerGroups = null;
  snapshotActiveLayerId = null;
}

// Noise direction type
type NoiseDirection = 'both' | 'positive' | 'negative';

// Export MaterialType from types
export type { MaterialType } from '../types/editor';

// Apply brightness noise to a color
function applyBrightnessNoise(color: RGBA, intensity: number, direction: NoiseDirection = 'both'): RGBA {
  let variation: number;
  if (direction === 'positive') {
    variation = Math.random() * intensity * 2.55;
  } else if (direction === 'negative') {
    variation = -Math.random() * intensity * 2.55;
  } else {
    variation = ((Math.random() - 0.5) * 2 * intensity * 2.55);
  }
  return {
    r: Math.max(0, Math.min(255, Math.round(color.r + variation))),
    g: Math.max(0, Math.min(255, Math.round(color.g + variation))),
    b: Math.max(0, Math.min(255, Math.round(color.b + variation))),
    a: color.a,
  };
}

// Apply hue shift to a color
function applyHueShift(color: RGBA, intensity: number, direction: NoiseDirection = 'both'): RGBA {
  const r = color.r / 255;
  const g = color.g / 255;
  const b = color.b / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;

  if (max === min) {
    return color;
  }

  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);

  let h = 0;
  if (max === r) {
    h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  } else if (max === g) {
    h = ((b - r) / d + 2) / 6;
  } else {
    h = ((r - g) / d + 4) / 6;
  }

  let shift: number;
  if (direction === 'positive') {
    shift = Math.random() * (intensity / 100) * 0.1;
  } else if (direction === 'negative') {
    shift = -Math.random() * (intensity / 100) * 0.1;
  } else {
    shift = (Math.random() - 0.5) * 2 * (intensity / 100) * 0.1;
  }
  h = (h + shift + 1) % 1;

  const hue2rgb = (p: number, q: number, t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };

  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;

  return {
    r: Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    g: Math.round(hue2rgb(p, q, h) * 255),
    b: Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
    a: color.a,
  };
}

// Apply saturation shift
function applySaturationShift(color: RGBA, intensity: number, direction: NoiseDirection = 'both'): RGBA {
  const r = color.r / 255;
  const g = color.g / 255;
  const b = color.b / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;

  if (max === min) return color;

  const d = max - min;
  let s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) {
    h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  } else if (max === g) {
    h = ((b - r) / d + 2) / 6;
  } else {
    h = ((r - g) / d + 4) / 6;
  }

  let shift: number;
  if (direction === 'positive') {
    shift = Math.random() * (intensity / 100) * 0.3;
  } else if (direction === 'negative') {
    shift = -Math.random() * (intensity / 100) * 0.3;
  } else {
    shift = (Math.random() - 0.5) * 2 * (intensity / 100) * 0.3;
  }
  s = Math.max(0, Math.min(1, s + shift));

  const hue2rgb = (p: number, q: number, t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };

  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;

  return {
    r: Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    g: Math.round(hue2rgb(p, q, h) * 255),
    b: Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
    a: color.a,
  };
}

// Material-specific noise application
function applyMaterialNoise(
  color: RGBA,
  brightness: number,
  hue: number,
  brightnessDir: NoiseDirection,
  hueDir: NoiseDirection,
  material: MaterialType
): RGBA {
  let result = { ...color };

  switch (material) {
    case 'hair': {
      if (brightness > 0) {
        const darkBias = Math.random() < 0.7 ? 'negative' : 'positive';
        result = applyBrightnessNoise(result, brightness * 1.2, darkBias);
      }
      if (hue > 0) {
        result = applyHueShift(result, hue * 0.5, 'positive');
      }
      break;
    }

    case 'cloth': {
      if (brightness > 0) {
        result = applyBrightnessNoise(result, brightness * 0.8, brightnessDir);
      }
      if (hue > 0) {
        result = applySaturationShift(result, hue * 0.6, 'negative');
        result = applyHueShift(result, hue * 0.3, hueDir);
      }
      break;
    }

    case 'skin': {
      if (brightness > 0) {
        result = applyBrightnessNoise(result, brightness * 0.6, brightnessDir);
      }
      if (hue > 0) {
        result = applyHueShift(result, hue * 0.7, 'positive');
        result = applySaturationShift(result, hue * 0.3, 'both');
      }
      break;
    }

    case 'metal': {
      if (brightness > 0) {
        const isHighlight = Math.random() < 0.3;
        if (isHighlight) {
          result = applyBrightnessNoise(result, brightness * 2.0, 'positive');
        } else {
          result = applyBrightnessNoise(result, brightness * 0.8, 'negative');
        }
      }
      if (hue > 0) {
        result = applySaturationShift(result, hue * 0.4, 'negative');
      }
      break;
    }

    case 'plastic': {
      if (brightness > 0) {
        result = applyBrightnessNoise(result, brightness * 0.5, brightnessDir);
      }
      if (hue > 0) {
        result = applyHueShift(result, hue * 0.4, hueDir);
      }
      break;
    }

    case 'other':
    default: {
      if (brightness > 0) {
        result = applyBrightnessNoise(result, brightness, brightnessDir);
      }
      if (hue > 0) {
        result = applyHueShift(result, hue, hueDir);
      }
      break;
    }
  }

  return result;
}

// Auto-create layer helper
function ensureActiveLayer(state: EditorState, set: (partial: Partial<EditorState> | ((state: EditorState) => Partial<EditorState>)) => void): string {
  if (state.activeLayerId) {
    const layer = state.layers.find(l => l.id === state.activeLayerId);
    if (layer) return state.activeLayerId;
  }

  // Auto-create a new layer
  const id = generateId();
  const maxOrder = state.layers.length > 0 ? Math.max(...state.layers.map(l => l.order)) : -1;
  const newLayer: Layer = {
    id,
    name: '新規レイヤー',
    baseColor: state.drawingColor,
    noiseSettings: { brightness: 0, hue: 0 },
    groupId: null,
    order: maxOrder + 1,
    layerType: 'direct',
    visible: true,
    opacity: 100,
    pixels: createEmptyLayerPixels(),
  };

  // PixelEngine にも登録する（描いたピクセルが Worker 側に反映されるように）
  getPixelEngine().createLayer(id, newLayer.order);

  set({
    layers: [...state.layers, newLayer],
    activeLayerId: id,
    compositeCache: null,
  });

  return id;
}

// ---- 永続化（IndexedDB） ----
// Zustand の persist は set() のたびに storage.setItem を呼ぶ（1ピクセル描くごと・ホバーごとなど）。
// そのまま JSON 化して書き込むと重いため、PersistStorage のレベルで
//   1. 永続化対象のフィールドが参照レベルで変わっていなければ何もしない
//   2. 変わっていれば最新の値だけを保持し、一定時間まとめてから JSON 化して書き込む
//   3. 前回書き込んだ JSON と同一なら書き込まない
// ようにしている。ページを閉じる・非表示にするときは待たずに書き込む。

const IDB_NAME = 'skin-crafter';
const IDB_STORE = 'store';
// 最後の変更からこの時間が経ったら書き込む
const PERSIST_DEBOUNCE_MS = 400;
// 変更が続いても、最初の未保存の変更からこの時間以内には書き込む
const PERSIST_MAX_WAIT_MS = 2000;

// 接続は使い回す（閉じられた・エラーになった場合は次回開き直す）
let idbPromise: Promise<IDBDatabase> | null = null;

function openIDB(): Promise<IDBDatabase> {
  if (!idbPromise) {
    idbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(IDB_STORE);
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onclose = () => {
          idbPromise = null;
        };
        db.onversionchange = () => {
          db.close();
          idbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => reject(req.error);
    }).catch((error) => {
      idbPromise = null;
      throw error;
    });
  }
  return idbPromise;
}

function idbRequest<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openIDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, mode);
        const req = run(tx.objectStore(IDB_STORE));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
        // タスク終了を待たずにコミットする（ページを閉じる直前の書き込みが中断されにくくなる）
        if (mode === 'readwrite') tx.commit?.();
      })
  );
}

// Persisted state subset (no actions, no transient state)
type PersistedState = Pick<EditorState, 'layers' | 'layerGroups' | 'palette' | 'modelType' | 'showLayer2' | 'preservePixels' | 'canvasBackground'>;

const PERSISTED_KEYS = ['layers', 'layerGroups', 'palette', 'modelType', 'showLayer2', 'preservePixels', 'canvasBackground'] as const satisfies readonly (keyof PersistedState)[];

// ストアは常に新しい配列・オブジェクトで更新されるため、参照比較で変更を検出できる
const PERSIST_VERSION = 0;

function partializeState(state: EditorState): PersistedState {
  return {
    layers: state.layers,
    layerGroups: state.layerGroups,
    palette: state.palette,
    modelType: state.modelType,
    showLayer2: state.showLayer2,
    preservePixels: state.preservePixels,
    canvasBackground: state.canvasBackground,
  };
}

function isSamePersistedState(a: PersistedState, b: PersistedState): boolean {
  return PERSISTED_KEYS.every((key) => Object.is(a[key], b[key]));
}

// getInitialJson: 初期状態を書き込んだ場合の JSON（読み込み失敗時の上書き防止に使う）
function createIdbPersistStorage(getInitialJson: () => string): PersistStorage<PersistedState> {
  // 最後に受け取った永続化対象の値（変更検出用）
  let lastSeen: PersistedState | null = null;
  // 最後に書き込んだ（または読み込んだ）JSON
  let lastWritten: string | null = null;
  let pending: { name: string; value: StorageValue<PersistedState> } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingSince = 0;
  // 初回の読み込み（hydration）が終わるまでは一切書き込まない。
  // 読み込み前の set()（初回描画の compositeCache など）で初期状態が保存済みデータを
  // 上書きしてしまうのを防ぐ（永続化対象は読み込み後に保存済みの値で置き換えられる）
  let hydrated = false;

  const cancelPending = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pending = null;
  };

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!pending || !hydrated) return;
    const { name, value } = pending;
    pending = null;
    const json = JSON.stringify(value);
    if (json === lastWritten) return;
    lastWritten = json;
    idbRequest('readwrite', (store) => store.put(json, name)).catch((error) => {
      // 次回の set() で（永続化対象が変わっていなくても）再度書き込めるようにする
      lastWritten = null;
      lastSeen = null;
      console.error('[skin-crafter] プロジェクトの保存に失敗しました', error);
    });
  };

  const schedule = () => {
    const now = performance.now();
    if (timer === null) {
      pendingSince = now;
    } else {
      clearTimeout(timer);
    }
    const wait = Math.min(PERSIST_DEBOUNCE_MS, PERSIST_MAX_WAIT_MS - (now - pendingSince));
    timer = setTimeout(flush, Math.max(0, wait));
  };

  // ページを閉じる・別タブに切り替えるときは待たずに書き込む
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
  }

  return {
    getItem: async (name) => {
      try {
        const json = await idbRequest<string | undefined>('readonly', (store) => store.get(name));
        if (typeof json !== 'string') return null;
        const value = JSON.parse(json) as StorageValue<PersistedState>;
        // 読み込み完了前に積まれた書き込み（初期状態）は破棄する
        cancelPending();
        // 読み込んだ内容をそのまま書き戻さないよう、変更検出の基準にする
        // （persist の merge は読み込んだオブジェクトをそのままストアに入れる）
        lastWritten = json;
        lastSeen = value.state;
        return value;
      } catch (error) {
        // 読み込めなかった保存データを、初期状態（空）の書き込みで上書きしないよう、
        // 初期状態を「書き込み済み」とみなす（実際に変更されたときだけ書き込まれる）
        lastWritten = getInitialJson();
        throw error;
      } finally {
        hydrated = true;
        // 保存データがなかった（初回訪問）・読み込みに失敗した場合は、積まれていた書き込みを行う
        if (pending) schedule();
      }
    },
    setItem: (name, value) => {
      if (lastSeen && isSamePersistedState(lastSeen, value.state)) return;
      lastSeen = value.state;
      pending = { name, value };
      if (hydrated) schedule();
    },
    removeItem: (name) => {
      cancelPending();
      lastSeen = null;
      lastWritten = null;
      return idbRequest('readwrite', (store) => store.delete(name));
    },
  };
}

// PixelEngine sync after hydration
function syncLayersToEngine(layers: Layer[]) {
  const engine = getPixelEngine();
  engine.clearAllLayers();
  for (const layer of layers) {
    engine.createLayer(layer.id, layer.order);
    engine.setLayerData(layer.id, layer.order, layerPixelsToUint8(layer.pixels));
  }
}

export const useEditorStore = create<EditorState>()(
  persist(
    (set, get) => ({
  // Initial state
  layers: [],
  layerGroups: [],
  compositeCache: null,
  activeLayerId: null,
  activeTool: 'pencil',
  previousTool: 'pencil',
  layerColorPickTarget: null,
  highlightedLayerId: null,
  drawingColor: { r: 0, g: 0, b: 0, a: 255 },
  editorMode: 'skin',
  modelType: 'steve',
  showLayer2: true,
  canvasBackground: DEFAULT_CANVAS_BACKGROUND,
  preservePixels: false,
  theme: 'system',
  history: [],
  historyIndex: -1,
  previewVersion: 0,
  palette: [],

  // Get composite (with caching)
  // Note: compositeCache is invalidated when layers change, but lazily recomputed
  getComposite: () => {
    const state = get();
    // キャッシュは計算に使ったレイヤー・グループの配列と結び付ける。ストアの変更は常に新しい配列を
    // 作るので、キャッシュの破棄を忘れた操作があっても古い合成結果は返らない
    if (
      state.compositeCache &&
      compositeSource?.layers === state.layers &&
      compositeSource.layerGroups === state.layerGroups
    ) {
      return state.compositeCache;
    }

    const composite = computeLayerComposite(state.layers, state.layerGroups);
    compositeSource = { layers: state.layers, layerGroups: state.layerGroups };
    // Use setState without triggering re-render cycle for cache update
    set({ compositeCache: composite });
    return composite;
  },

  // Pixel actions - now modifies only the active layer
  // Optimized: directly mutates pixel array, creates shallow copy of layer reference
  // Also sends data to PixelEngine for high-performance rendering
  setPixel: (x, y, color) => {
    if (x < 0 || x >= SKIN_WIDTH || y < 0 || y >= SKIN_HEIGHT) return;

    const state = get();
    const { layerGroups, preservePixels } = state;

    // Ensure we have an active layer (auto-create if needed)
    const activeLayerId = ensureActiveLayer(state, set);

    // Get updated state after potential layer creation
    const updatedState = get();
    const layerIndex = updatedState.layers.findIndex(l => l.id === activeLayerId);
    if (layerIndex === -1) return;

    const layer = updatedState.layers[layerIndex];
    const currentPixel = layer.pixels[y]?.[x] ?? null;

    // Skip if preservePixels is enabled and pixel already has content
    if (preservePixels && currentPixel && currentPixel.a > 0) {
      return;
    }

    // Determine the color to use
    let newColor: RGBA | null;
    if (color === null) {
      newColor = null;
    } else {
      newColor = layer.layerType === 'direct' ? color : layer.baseColor;
    }

    // Check if pixel is already the same
    if (rgbaEqual(currentPixel, newColor)) {
      return;
    }

    // Take snapshot if this is the first change in a drawing session
    ensureSnapshot(updatedState.layers, layerGroups, updatedState.activeLayerId);

    // Directly mutate the pixel array for performance
    // Create new layer reference only (shallow copy) to trigger React updates
    layer.pixels[y][x] = newColor ? { ...newColor } : null;

    // Send to PixelEngine for high-performance rendering
    const engine = getPixelEngine();
    if (newColor) {
      engine.setPixel(activeLayerId, x, y, newColor.r, newColor.g, newColor.b, newColor.a);
    } else {
      engine.erasePixel(activeLayerId, x, y);
    }

    // Create a new layers array with the same layer reference
    // (Zustand detects change via array reference, component uses layer.pixels)
    const newLayers = updatedState.layers.slice();
    newLayers[layerIndex] = { ...layer };

    set({ layers: newLayers });
  },

  setPixelRect: (x1, y1, x2, y2, color) => {
    const state = get();
    const { layerGroups, preservePixels } = state;

    // Ensure we have an active layer
    const activeLayerId = ensureActiveLayer(state, set);

    // Get updated state
    const updatedState = get();
    const layerIndex = updatedState.layers.findIndex(l => l.id === activeLayerId);
    if (layerIndex === -1) return;

    // Take snapshot before making changes
    takeSnapshot(updatedState.layers, layerGroups, updatedState.activeLayerId);

    const layer = updatedState.layers[layerIndex];
    const layerPixels = layer.pixels;

    const minX = Math.max(0, Math.min(x1, x2));
    const maxX = Math.min(SKIN_WIDTH - 1, Math.max(x1, x2));
    const minY = Math.max(0, Math.min(y1, y2));
    const maxY = Math.min(SKIN_HEIGHT - 1, Math.max(y1, y2));

    // Determine the color to use
    const colorToUse = color === null ? null : (layer.layerType === 'direct' ? color : layer.baseColor);

    // Directly mutate pixels for performance
    const engine = getPixelEngine();
    let skippedAny = false;
    for (let y = minY; y <= maxY; y++) {
      const row = layerPixels[y];
      for (let x = minX; x <= maxX; x++) {
        const existingPixel = row[x];
        if (preservePixels && existingPixel && existingPixel.a > 0) {
          skippedAny = true;
          continue;
        }
        row[x] = colorToUse ? { ...colorToUse } : null;
      }
    }

    // Send to PixelEngine for high-performance rendering
    if (skippedAny) {
      // 上書き禁止で残したピクセルがある場合は、実際に塗ったピクセルだけを送る
      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
          const pixel = layerPixels[y][x];
          if (pixel) {
            engine.setPixel(activeLayerId, x, y, pixel.r, pixel.g, pixel.b, pixel.a);
          } else {
            engine.erasePixel(activeLayerId, x, y);
          }
        }
      }
    } else if (colorToUse) {
      engine.setPixelRect(activeLayerId, minX, minY, maxX, maxY, colorToUse.r, colorToUse.g, colorToUse.b, colorToUse.a);
    } else {
      engine.erasePixelRect(activeLayerId, minX, minY, maxX, maxY);
    }

    // Create shallow copies to trigger React updates
    const newLayers = updatedState.layers.slice();
    newLayers[layerIndex] = { ...layer };

    const { saveToHistory } = get();
    set({ layers: newLayers, compositeCache: null });
    saveToHistory();
    set((state) => ({ previewVersion: state.previewVersion + 1 }));
  },

  commitDrawing: () => {
    const { saveToHistory } = get();
    saveToHistory();
    set((state) => ({ compositeCache: null, previewVersion: state.previewVersion + 1 }));
  },

  setActiveTool: (tool) => set((state) => {
    if (tool === 'eyedropper') {
      // スポイトに切り替えるときは、戻り先として現在のツールを記録する
      return state.activeTool === 'eyedropper' ? {} : { activeTool: tool, previousTool: state.activeTool };
    }
    // 他のツールに切り替えたら基本色の取得は終了
    return { activeTool: tool, layerColorPickTarget: null };
  }),
  applyPickedColor: (color) => {
    const { layerColorPickTarget: target, layers, updateLayerColor, saveToHistory } = get();
    if (target && layers.some((l) => l.id === target)) {
      updateLayerColor(target, { ...color });
      saveToHistory();
      set((state) => ({ activeTool: state.previousTool, layerColorPickTarget: null }));
    } else {
      set((state) => ({ drawingColor: { ...color }, activeTool: state.previousTool, layerColorPickTarget: null }));
    }
  },
  startLayerColorPick: (layerId) => set((state) => ({
    layerColorPickTarget: layerId,
    activeTool: 'eyedropper',
    previousTool: state.activeTool === 'eyedropper' ? state.previousTool : state.activeTool,
  })),
  endLayerColorPick: () => set((state) => ({ layerColorPickTarget: null, activeTool: state.previousTool })),
  setActiveLayer: (layerId) => set({ activeLayerId: layerId }),
  setHighlightedLayer: (layerId) => set({ highlightedLayerId: layerId }),
  setDrawingColor: (color) => set({ drawingColor: color }),

  // Layer actions
  createLayer: (name, color, layerType = 'singleColor') => {
    const id = generateId();
    const { layers } = get();
    const maxOrder = layers.length > 0 ? Math.max(...layers.map(l => l.order)) : -1;
    const newLayer: Layer = {
      id,
      name,
      baseColor: color,
      noiseSettings: { brightness: 0, hue: 0 },
      groupId: null,
      order: maxOrder + 1,
      layerType,
      visible: true,
      opacity: 100,
      pixels: createEmptyLayerPixels(),
    };

    // Create layer in PixelEngine
    const engine = getPixelEngine();
    engine.createLayer(id, maxOrder + 1);

    set((state) => ({
      layers: [...state.layers, newLayer],
      activeLayerId: id,
      compositeCache: null,
    }));
    return id;
  },

  updateLayerColor: (layerId, color) => {
    const { layers, layerGroups } = get();
    const layerIndex = layers.findIndex(l => l.id === layerId);
    if (layerIndex === -1) return;

    // 一連の色変更（ドラッグ中など）の最初だけスナップショットを取り、
    // 操作完了時に呼び出し側が saveToHistory() で 1 件の履歴として確定する
    ensureSnapshot(layers, layerGroups, get().activeLayerId);

    const layer = layers[layerIndex];
    const newLayerPixels = cloneLayerPixels(layer.pixels);

    // Update all pixels in this layer to the new color (for singleColor mode)
    if (layer.layerType === 'singleColor') {
      for (let y = 0; y < SKIN_HEIGHT; y++) {
        for (let x = 0; x < SKIN_WIDTH; x++) {
          if (newLayerPixels[y][x]?.a && newLayerPixels[y][x]!.a > 0) {
            newLayerPixels[y][x] = { ...color };
          }
        }
      }
    }

    const newLayers = [...layers];
    newLayers[layerIndex] = { ...layer, baseColor: color, pixels: newLayerPixels };

    // Sync to PixelEngine
    const engine = getPixelEngine();
    engine.setLayerData(layerId, layer.order, layerPixelsToUint8(newLayerPixels));

    set((state) => ({ layers: newLayers, compositeCache: null, previewVersion: state.previewVersion + 1 }));
  },

  updateLayerName: (layerId, name) => {
    set((state) => ({
      layers: state.layers.map((l) =>
        l.id === layerId ? { ...l, name } : l
      ),
    }));
  },

  updateLayerType: (layerId, layerType) => {
    set((state) => ({
      layers: state.layers.map((l) =>
        l.id === layerId ? { ...l, layerType } : l
      ),
    }));
  },

  updateLayerOpacity: (layerId, opacity) => {
    set((state) => ({
      layers: state.layers.map((l) =>
        l.id === layerId ? { ...l, opacity: Math.max(0, Math.min(100, opacity)) } : l
      ),
      compositeCache: null,
      previewVersion: state.previewVersion + 1,
    }));
  },

  toggleLayerVisibility: (layerId) => {
    set((state) => ({
      layers: state.layers.map((l) =>
        l.id === layerId ? { ...l, visible: !l.visible } : l
      ),
      compositeCache: null,
      previewVersion: state.previewVersion + 1,
    }));
  },

  deleteLayer: (layerId) => {
    const { activeLayerId } = get();

    // Delete layer from PixelEngine
    const engine = getPixelEngine();
    engine.deleteLayer(layerId);

    set((state) => ({
      layers: state.layers.filter((l) => l.id !== layerId),
      activeLayerId: activeLayerId === layerId ? null : activeLayerId,
      compositeCache: null,
      previewVersion: state.previewVersion + 1,
    }));
  },

  applyNoise: (layerId, brightness, hue, brightnessDirection = 'both', hueDirection = 'both', material = 'other') => {
    const { layers } = get();
    const layerIndex = layers.findIndex(l => l.id === layerId);
    if (layerIndex === -1) return;

    const layer = layers[layerIndex];
    const newLayerPixels = cloneLayerPixels(layer.pixels);

    // Apply noise to all pixels in this layer
    for (let y = 0; y < SKIN_HEIGHT; y++) {
      for (let x = 0; x < SKIN_WIDTH; x++) {
        if (newLayerPixels[y][x]?.a && newLayerPixels[y][x]!.a > 0) {
          const newColor = applyMaterialNoise(
            layer.baseColor,
            brightness,
            hue,
            brightnessDirection,
            hueDirection,
            material
          );
          newLayerPixels[y][x] = newColor;
        }
      }
    }

    const newLayers = [...layers];
    newLayers[layerIndex] = {
      ...layer,
      // 向きは符号として残す（レイヤー設定を開き直したときにスライダーを同じ位置に戻すため）
      noiseSettings: {
        brightness: brightnessDirection === 'negative' ? -brightness : brightness,
        hue: hueDirection === 'negative' ? -hue : hue,
        material,
      },
      pixels: newLayerPixels,
    };

    // Sync to PixelEngine
    const engine = getPixelEngine();
    engine.setLayerData(layerId, layer.order, layerPixelsToUint8(newLayerPixels));

    set((state) => ({ layers: newLayers, compositeCache: null, previewVersion: state.previewVersion + 1 }));
  },

  resetNoise: (layerId) => {
    const { layers } = get();
    const layerIndex = layers.findIndex(l => l.id === layerId);
    if (layerIndex === -1) return;

    const layer = layers[layerIndex];
    const newLayerPixels = cloneLayerPixels(layer.pixels);

    // Reset all pixels to base color
    for (let y = 0; y < SKIN_HEIGHT; y++) {
      for (let x = 0; x < SKIN_WIDTH; x++) {
        if (newLayerPixels[y][x]?.a && newLayerPixels[y][x]!.a > 0) {
          newLayerPixels[y][x] = { ...layer.baseColor };
        }
      }
    }

    const newLayers = [...layers];
    newLayers[layerIndex] = {
      ...layer,
      noiseSettings: { brightness: 0, hue: 0, material: undefined },
      pixels: newLayerPixels,
    };

    // Sync to PixelEngine
    const engine = getPixelEngine();
    engine.setLayerData(layerId, layer.order, layerPixelsToUint8(newLayerPixels));

    set((state) => ({ layers: newLayers, compositeCache: null, previewVersion: state.previewVersion + 1 }));
  },

  reorderLayer: (layerId, newOrder, newGroupId) => {
    getPixelEngine().setLayerOrder(layerId, newOrder);
    set((state) => ({
      layers: state.layers.map((l) =>
        l.id === layerId ? { ...l, order: newOrder, groupId: newGroupId } : l
      ),
      compositeCache: null,
      previewVersion: state.previewVersion + 1,
    }));
  },

  duplicateLayer: (layerId) => {
    const { layers, layerGroups, saveToHistory } = get();
    const layer = layers.find((l) => l.id === layerId);
    if (!layer) return null;

    takeSnapshot(layers, layerGroups, get().activeLayerId);

    const newId = generateId();
    const maxOrder = layers.length > 0 ? Math.max(...layers.map(l => l.order)) : -1;
    const newLayer: Layer = {
      ...layer,
      id: newId,
      name: `${layer.name} のコピー`,
      baseColor: { ...layer.baseColor },
      noiseSettings: { ...layer.noiseSettings },
      order: maxOrder + 1,
      groupId: null,
      opacity: layer.opacity ?? 100,
      pixels: cloneLayerPixels(layer.pixels),
    };

    // Duplicate layer in PixelEngine
    const engine = getPixelEngine();
    engine.duplicateLayer(layerId, newId, maxOrder + 1);

    set((state) => ({
      layers: [...state.layers, newLayer],
      activeLayerId: newId,
      compositeCache: null,
      previewVersion: state.previewVersion + 1,
    }));
    // 変更後の状態との差分を 1 件の履歴として記録する（set より前だと差分が空になる）
    saveToHistory();

    return newId;
  },

  // Layer group actions
  createLayerGroup: (name) => {
    const id = generateId();
    const { layerGroups } = get();
    const maxOrder = layerGroups.length > 0 ? Math.max(...layerGroups.map(g => g.order)) : -1;
    const newGroup: LayerGroup = {
      id,
      name,
      collapsed: false,
      order: maxOrder + 1,
      visible: true,
    };
    set((state) => ({
      layerGroups: [...state.layerGroups, newGroup],
    }));
    return id;
  },

  updateLayerGroupName: (groupId, name) => {
    set((state) => ({
      layerGroups: state.layerGroups.map((g) =>
        g.id === groupId ? { ...g, name } : g
      ),
    }));
  },

  deleteLayerGroup: (groupId) => {
    set((state) => ({
      layerGroups: state.layerGroups.filter((g) => g.id !== groupId),
      layers: state.layers.map((l) =>
        l.groupId === groupId ? { ...l, groupId: null } : l
      ),
      compositeCache: null,
      previewVersion: state.previewVersion + 1,
    }));
  },

  toggleLayerGroupCollapsed: (groupId) => {
    set((state) => ({
      layerGroups: state.layerGroups.map((g) =>
        g.id === groupId ? { ...g, collapsed: !g.collapsed } : g
      ),
    }));
  },

  toggleLayerGroupVisibility: (groupId) => {
    set((state) => ({
      layerGroups: state.layerGroups.map((g) =>
        g.id === groupId ? { ...g, visible: !g.visible } : g
      ),
      compositeCache: null,
      previewVersion: state.previewVersion + 1,
    }));
  },

  reorderLayerGroup: (groupId, newOrder) => {
    set((state) => ({
      layerGroups: state.layerGroups.map((g) =>
        g.id === groupId ? { ...g, order: newOrder } : g
      ),
      compositeCache: null,
      previewVersion: state.previewVersion + 1,
    }));
  },

  moveLayerToGroup: (layerId, groupId) => {
    set((state) => {
      const layer = state.layers.find((l) => l.id === layerId);
      if (!layer) return state;

      // 移すレイヤー自身は除く（すでに末尾にあるなら order は変わらない）
      const targetLayers = state.layers.filter((l) => l.groupId === groupId && l.id !== layerId);
      const maxOrder = targetLayers.length > 0 ? Math.max(...targetLayers.map(l => l.order)) : -1;
      getPixelEngine().setLayerOrder(layerId, maxOrder + 1);

      return {
        layers: state.layers.map((l) =>
          l.id === layerId ? { ...l, groupId, order: maxOrder + 1 } : l
        ),
        compositeCache: null,
        previewVersion: state.previewVersion + 1,
      };
    });
  },

  // Settings actions
  setModelType: (type) => set({ modelType: type }),
  toggleLayer2: () => set((state) => ({ showLayer2: !state.showLayer2 })),
  togglePreservePixels: () => set((state) => ({ preservePixels: !state.preservePixels })),
  setTheme: (theme) => set({ theme }),
  setCanvasBackground: (background) => set({ canvasBackground: background }),
  // 切り替えるときは「キャンバスから取得」を終える（取得先のキャンバスが見えなくなるため）
  setEditorMode: (mode) => set((state) => (
    state.editorMode === mode
      ? {}
      : { editorMode: mode, layerColorPickTarget: null, activeTool: state.layerColorPickTarget ? state.previousTool : state.activeTool }
  )),

  // History actions
  saveToHistory: () => {
    const { layers, layerGroups, history, historyIndex, activeLayerId } = get();

    const diff = calculateDiff(layers, layerGroups);
    const activeLayerIdBefore = snapshotActiveLayerId;
    clearSnapshot();

    if (!diff) {
      return;
    }
    diff.activeLayerIdBefore = activeLayerIdBefore;
    diff.activeLayerIdAfter = activeLayerId;

    const newHistory = history.slice(0, historyIndex + 1);
    newHistory.push(diff);

    if (newHistory.length > MAX_HISTORY) {
      newHistory.shift();
    }

    set({
      history: newHistory,
      historyIndex: newHistory.length - 1,
    });
  },

  recordHistory: (apply) => {
    const { layers, layerGroups, activeLayerId } = get();
    ensureSnapshot(layers, layerGroups, activeLayerId);
    apply();
    get().saveToHistory();
  },

  undo: () => {
    const { layers, layerGroups, history, historyIndex } = get();
    if (historyIndex < 0) return;

    const entry = history[historyIndex];
    const engine = getPixelEngine();

    // Build layer map for updates
    const layerMap = new Map(layers.map(l => [l.id, cloneLayer(l)]));

    // Reverse pixel changes
    for (const change of entry.pixelChanges) {
      const layer = layerMap.get(change.layerId);
      if (layer) {
        layer.pixels[change.y][change.x] = change.oldPixel ? { ...change.oldPixel } : null;
        // Sync to PixelEngine
        if (change.oldPixel) {
          engine.setPixel(change.layerId, change.x, change.y, change.oldPixel.r, change.oldPixel.g, change.oldPixel.b, change.oldPixel.a);
        } else {
          engine.erasePixel(change.layerId, change.x, change.y);
        }
      }
    }

    // Reverse layer changes
    for (const change of entry.layerChanges) {
      if (change.type === 'add') {
        layerMap.delete(change.layerId);
        engine.deleteLayer(change.layerId);
      } else if (change.type === 'remove' && change.oldLayer) {
        layerMap.set(change.layerId, cloneLayer(change.oldLayer));
        engine.createLayer(change.layerId, change.oldLayer.order);
        engine.setLayerData(change.layerId, change.oldLayer.order, layerPixelsToUint8(change.oldLayer.pixels));
      } else if (change.type === 'update' && change.oldLayer && change.newLayer) {
        const existing = layerMap.get(change.layerId);
        if (existing) {
          // ピクセルは pixelChanges で戻すので、この履歴で変わった設定だけを戻す
          const restored = applyChangedFields(existing, change.newLayer, change.oldLayer, ['pixels']);
          layerMap.set(change.layerId, restored);
          if (restored.order !== existing.order) engine.setLayerOrder(change.layerId, restored.order);
        }
      }
    }

    // Reverse layer group changes
    let newLayerGroups = [...layerGroups];
    for (const change of entry.layerGroupChanges) {
      if (change.type === 'add') {
        newLayerGroups = newLayerGroups.filter(g => g.id !== change.groupId);
      } else if (change.type === 'remove' && change.oldGroup) {
        newLayerGroups.push({ ...change.oldGroup });
      } else if (change.type === 'update' && change.oldGroup && change.newGroup) {
        const { oldGroup, newGroup } = change;
        newLayerGroups = newLayerGroups.map(g => g.id === change.groupId ? applyChangedFields(g, newGroup, oldGroup) : g);
      }
    }

    const restoredLayers = withoutMissingGroups(Array.from(layerMap.values()), newLayerGroups);
    set((state) => ({
      layers: restoredLayers,
      layerGroups: newLayerGroups,
      activeLayerId: pickActiveLayerId(entry.activeLayerIdBefore, state.activeLayerId, restoredLayers),
      historyIndex: historyIndex - 1,
      compositeCache: null,
      previewVersion: state.previewVersion + 1,
    }));
  },

  redo: () => {
    const { layers, layerGroups, history, historyIndex } = get();
    if (historyIndex >= history.length - 1) return;

    const newIndex = historyIndex + 1;
    const entry = history[newIndex];
    const engine = getPixelEngine();

    // Build layer map for updates
    const layerMap = new Map(layers.map(l => [l.id, cloneLayer(l)]));

    // Apply pixel changes
    for (const change of entry.pixelChanges) {
      const layer = layerMap.get(change.layerId);
      if (layer) {
        layer.pixels[change.y][change.x] = change.newPixel ? { ...change.newPixel } : null;
        // Sync to PixelEngine
        if (change.newPixel) {
          engine.setPixel(change.layerId, change.x, change.y, change.newPixel.r, change.newPixel.g, change.newPixel.b, change.newPixel.a);
        } else {
          engine.erasePixel(change.layerId, change.x, change.y);
        }
      }
    }

    // Apply layer changes
    for (const change of entry.layerChanges) {
      if (change.type === 'add' && change.newLayer) {
        layerMap.set(change.layerId, cloneLayer(change.newLayer));
        engine.createLayer(change.layerId, change.newLayer.order);
        engine.setLayerData(change.layerId, change.newLayer.order, layerPixelsToUint8(change.newLayer.pixels));
      } else if (change.type === 'remove') {
        layerMap.delete(change.layerId);
        engine.deleteLayer(change.layerId);
      } else if (change.type === 'update' && change.oldLayer && change.newLayer) {
        const existing = layerMap.get(change.layerId);
        if (existing) {
          const reapplied = applyChangedFields(existing, change.oldLayer, change.newLayer, ['pixels']);
          layerMap.set(change.layerId, reapplied);
          if (reapplied.order !== existing.order) engine.setLayerOrder(change.layerId, reapplied.order);
        }
      }
    }

    // Apply layer group changes
    let newLayerGroups = [...layerGroups];
    for (const change of entry.layerGroupChanges) {
      if (change.type === 'add' && change.newGroup) {
        newLayerGroups.push({ ...change.newGroup });
      } else if (change.type === 'remove') {
        newLayerGroups = newLayerGroups.filter(g => g.id !== change.groupId);
      } else if (change.type === 'update' && change.oldGroup && change.newGroup) {
        const { oldGroup, newGroup } = change;
        newLayerGroups = newLayerGroups.map(g => g.id === change.groupId ? applyChangedFields(g, oldGroup, newGroup) : g);
      }
    }

    const restoredLayers = withoutMissingGroups(Array.from(layerMap.values()), newLayerGroups);
    set((state) => ({
      layers: restoredLayers,
      layerGroups: newLayerGroups,
      activeLayerId: pickActiveLayerId(entry.activeLayerIdAfter, state.activeLayerId, restoredLayers),
      historyIndex: newIndex,
      compositeCache: null,
      previewVersion: state.previewVersion + 1,
    }));
  },

  // File actions
  loadFromImageData: (imageData) => {
    const { layers, layerGroups, saveToHistory } = get();
    takeSnapshot(layers, layerGroups, get().activeLayerId);

    // Clear all layers in PixelEngine first
    const engine = getPixelEngine();
    engine.clearAllLayers();

    // Create a single layer for all imported pixels
    const layerId = generateId();
    const layerPixels = createEmptyLayerPixels();
    let hasPixels = false;

    for (let y = 0; y < SKIN_HEIGHT; y++) {
      for (let x = 0; x < SKIN_WIDTH; x++) {
        if (x < imageData.width && y < imageData.height) {
          const i = (y * imageData.width + x) * 4;
          const r = imageData.data[i];
          const g = imageData.data[i + 1];
          const b = imageData.data[i + 2];
          const a = imageData.data[i + 3];

          if (a > 0) {
            hasPixels = true;
            layerPixels[y][x] = { r, g, b, a };
          }
        }
      }
    }

    const newLayer: Layer = {
      id: layerId,
      name: 'インポート画像',
      baseColor: { r: 128, g: 128, b: 128, a: 255 },
      noiseSettings: { brightness: 0, hue: 0 },
      groupId: null,
      order: 0,
      layerType: 'direct',
      visible: true,
      opacity: 100,
      pixels: layerPixels,
    };

    // Sync layer data to PixelEngine
    if (hasPixels) {
      engine.createLayer(layerId, 0);
      engine.setLayerData(layerId, 0, layerPixelsToUint8(layerPixels));
    }

    set((state) => ({
      layers: hasPixels ? [newLayer] : [],
      layerGroups: [],
      activeLayerId: hasPixels ? layerId : null,
      compositeCache: null,
      previewVersion: state.previewVersion + 1,
    }));
    // 変更後の状態との差分を 1 件の履歴として記録する（set より前だと差分が空になる）
    saveToHistory();
  },

  loadProject: ({ layers, layerGroups, palette }) => {
    const engine = getPixelEngine();
    engine.clearAllLayers();
    for (const layer of layers) {
      engine.createLayer(layer.id, layer.order);
      engine.setLayerData(layer.id, layer.order, layerPixelsToUint8(layer.pixels));
    }

    // 前のプロジェクトの元に戻す情報（履歴・描きかけのスナップショット）は持ち越さない
    clearSnapshot();
    set((state) => ({
      layers,
      layerGroups,
      palette,
      activeLayerId: layers.length > 0 ? layers[0].id : null,
      layerColorPickTarget: null,
      history: [],
      historyIndex: -1,
      compositeCache: null,
      previewVersion: state.previewVersion + 1,
    }));
  },

  generateLayers: (options = {}) => {
    const { layers, layerGroups, saveToHistory } = get();
    takeSnapshot(layers, layerGroups, get().activeLayerId);
    const { threshold = 'normal', thresholdValue: customThreshold, applyNoise = true } = options;
    const finalThreshold = customThreshold ?? COLOR_THRESHOLD_PRESETS[threshold];

    // Get composite to generate layers from
    const composite = get().getComposite();
    const imageData = new ImageData(SKIN_WIDTH, SKIN_HEIGHT);
    for (let y = 0; y < SKIN_HEIGHT; y++) {
      for (let x = 0; x < SKIN_WIDTH; x++) {
        const i = (y * SKIN_WIDTH + x) * 4;
        const pixel = composite[y][x];
        imageData.data[i] = pixel.r;
        imageData.data[i + 1] = pixel.g;
        imageData.data[i + 2] = pixel.b;
        imageData.data[i + 3] = pixel.a;
      }
    }

    const { layers: newLayers } = generateLayersFromImageData(
      imageData,
      finalThreshold,
      applyNoise
    );

    // Sync all new layers to PixelEngine
    const engine = getPixelEngine();
    engine.clearAllLayers();
    for (const layer of newLayers) {
      engine.createLayer(layer.id, layer.order);
      engine.setLayerData(layer.id, layer.order, layerPixelsToUint8(layer.pixels));
    }

    set((state) => ({
      layers: newLayers,
      activeLayerId: newLayers.length > 0 ? newLayers[0].id : null,
      compositeCache: null,
      previewVersion: state.previewVersion + 1,
    }));
    // 変更後の状態との差分を 1 件の履歴として記録する（set より前だと差分が空になる）
    saveToHistory();
  },

  mergeLayersById: (sourceLayerId, targetLayerId) => {
    const { layers, layerGroups, saveToHistory } = get();
    takeSnapshot(layers, layerGroups, get().activeLayerId);

    const { layers: newLayers } = mergeLayers(
      layers,
      sourceLayerId,
      targetLayerId,
      layerGroups
    );

    // Sync merged layers to PixelEngine
    const engine = getPixelEngine();
    engine.deleteLayer(sourceLayerId);
    const targetLayer = newLayers.find(l => l.id === targetLayerId);
    if (targetLayer) {
      engine.setLayerData(targetLayerId, targetLayer.order, layerPixelsToUint8(targetLayer.pixels));
    }

    set((state) => ({
      layers: newLayers,
      activeLayerId: state.activeLayerId === sourceLayerId ? targetLayerId : state.activeLayerId,
      compositeCache: null,
      previewVersion: state.previewVersion + 1,
    }));
    // 変更後の状態との差分を 1 件の履歴として記録する（set より前だと差分が空になる）
    saveToHistory();
  },

  mergeSimilarLayersAction: (options = {}) => {
    const { layers, layerGroups, saveToHistory } = get();
    takeSnapshot(layers, layerGroups, get().activeLayerId);
    const { threshold = 'normal', thresholdValue: customThreshold, applyNoise = true } = options;
    const finalThreshold = customThreshold ?? COLOR_THRESHOLD_PRESETS[threshold];

    const { layers: newLayers } = mergeSimilarLayers(
      layers,
      finalThreshold,
      applyNoise,
      layerGroups
    );

    // Sync all new layers to PixelEngine (full rebuild)
    const engine = getPixelEngine();
    engine.clearAllLayers();
    for (const layer of newLayers) {
      engine.createLayer(layer.id, layer.order);
      engine.setLayerData(layer.id, layer.order, layerPixelsToUint8(layer.pixels));
    }

    set((state) => ({
      layers: newLayers,
      activeLayerId: newLayers.length > 0 ? newLayers[0].id : null,
      compositeCache: null,
      previewVersion: state.previewVersion + 1,
    }));
    // 変更後の状態との差分を 1 件の履歴として記録する（set より前だと差分が空になる）
    saveToHistory();
  },

  splitLayerByColorAction: (layerId, options = {}) => {
    const { layers, layerGroups, saveToHistory } = get();
    takeSnapshot(layers, layerGroups, get().activeLayerId);
    const { threshold = 'strict', thresholdValue: customThreshold, applyNoise = false } = options;
    const finalThreshold = customThreshold ?? COLOR_THRESHOLD_PRESETS[threshold];

    const { layers: newLayers } = splitLayerByColor(
      layers,
      layerId,
      finalThreshold,
      applyNoise
    );

    // Sync all layers to PixelEngine (full rebuild for split operation)
    const engine = getPixelEngine();
    engine.clearAllLayers();
    for (const layer of newLayers) {
      engine.createLayer(layer.id, layer.order);
      engine.setLayerData(layer.id, layer.order, layerPixelsToUint8(layer.pixels));
    }

    set((state) => ({
      layers: newLayers,
      compositeCache: null,
      previewVersion: state.previewVersion + 1,
    }));
    // 変更後の状態との差分を 1 件の履歴として記録する（set より前だと差分が空になる）
    saveToHistory();
  },

  splitLayerBySelectionAction: (layerId, selectedPixels) => {
    const { layers, layerGroups, saveToHistory } = get();
    takeSnapshot(layers, layerGroups, get().activeLayerId);

    const { layers: newLayers, newLayerId } = splitLayerBySelection(
      layers,
      layerId,
      selectedPixels
    );

    if (newLayerId) {
      // Sync affected layers to PixelEngine
      const engine = getPixelEngine();
      const originalLayer = newLayers.find(l => l.id === layerId);
      const newLayer = newLayers.find(l => l.id === newLayerId);
      if (originalLayer) {
        engine.setLayerData(layerId, originalLayer.order, layerPixelsToUint8(originalLayer.pixels));
      }
      if (newLayer) {
        engine.createLayer(newLayerId, newLayer.order);
        engine.setLayerData(newLayerId, newLayer.order, layerPixelsToUint8(newLayer.pixels));
      }
      // 新しいレイヤーを差し込んだ分、後ろへずれたレイヤーの重なり順を反映する
      const previousOrders = new Map(layers.map((l) => [l.id, l.order]));
      for (const l of newLayers) {
        if (l.id !== layerId && l.id !== newLayerId && previousOrders.get(l.id) !== l.order) {
          engine.setLayerOrder(l.id, l.order);
        }
      }

      set((state) => ({
        layers: newLayers,
        activeLayerId: newLayerId,
        compositeCache: null,
        previewVersion: state.previewVersion + 1,
      }));
      // 変更後の状態との差分を 1 件の履歴として記録する（set より前だと差分が空になる）
      saveToHistory();
    } else {
      // 何も分割しなかった場合は、取ったスナップショットを次の操作に持ち越さない
      clearSnapshot();
    }

    return newLayerId;
  },

  blendBordersAction: (blendStrength = 15, layerId?: string) => {
    const { layers, layerGroups, saveToHistory } = get();
    takeSnapshot(layers, layerGroups, get().activeLayerId);

    const { layers: newLayers } = blendBorderPixels(layers, blendStrength, layerId);

    // Sync affected layers to PixelEngine
    const engine = getPixelEngine();
    if (layerId) {
      const layer = newLayers.find(l => l.id === layerId);
      if (layer) {
        engine.setLayerData(layerId, layer.order, layerPixelsToUint8(layer.pixels));
      }
    } else {
      // All layers were affected
      for (const layer of newLayers) {
        engine.setLayerData(layer.id, layer.order, layerPixelsToUint8(layer.pixels));
      }
    }

    set((state) => ({ layers: newLayers, compositeCache: null, previewVersion: state.previewVersion + 1 }));
    // 変更後の状態との差分を 1 件の履歴として記録する（set より前だと差分が空になる）
    saveToHistory();
  },

  getImageData: () => {
    const composite = get().getComposite();
    const imageData = new ImageData(SKIN_WIDTH, SKIN_HEIGHT);

    for (let y = 0; y < SKIN_HEIGHT; y++) {
      for (let x = 0; x < SKIN_WIDTH; x++) {
        const i = (y * SKIN_WIDTH + x) * 4;
        const pixel = composite[y][x];
        imageData.data[i] = pixel.r;
        imageData.data[i + 1] = pixel.g;
        imageData.data[i + 2] = pixel.b;
        imageData.data[i + 3] = pixel.a;
      }
    }

    return imageData;
  },

  reset: () => {
    // Clear all layers in PixelEngine
    const engine = getPixelEngine();
    engine.clearAllLayers();
    // 確定前の変更のスナップショットが残っていると、次の操作の履歴に前のレイヤーが混ざる
    clearSnapshot();

    set((state) => ({
      layers: [],
      layerGroups: [],
      activeLayerId: null,
      activeTool: 'pencil',
      previousTool: 'pencil',
      layerColorPickTarget: null,
      highlightedLayerId: null,
      history: [],
      historyIndex: -1,
      compositeCache: null,
      previewVersion: state.previewVersion + 1,
    }));
  },

  // Palette actions
  addToPalette: (color, name) => {
    const id = generateId();
    set((state) => ({
      palette: [...state.palette, { id, color: { ...color }, name }],
    }));
    return id;
  },

  removeFromPalette: (id) => {
    set((state) => ({
      palette: state.palette.filter((p) => p.id !== id),
    }));
  },

  updatePaletteColor: (id, color) => {
    set((state) => ({
      palette: state.palette.map((p) =>
        p.id === id ? { ...p, color: { ...color } } : p
      ),
    }));
  },

  renamePaletteColor: (id, name) => {
    set((state) => ({
      palette: state.palette.map((p) =>
        // 空文字は名前なしとして扱う
        p.id === id ? { ...p, name: name.trim() || undefined } : p
      ),
    }));
  },

  clearPalette: () => {
    set({ palette: [] });
  },
}),
    {
      name: 'skin-crafter-project',
      version: PERSIST_VERSION,
      storage: createIdbPersistStorage((): string =>
        JSON.stringify({ state: partializeState(useEditorStore.getInitialState()), version: PERSIST_VERSION })
      ),
      partialize: partializeState,
      merge: (persistedState, currentState) => {
        const persisted = persistedState as Partial<PersistedState> | undefined;
        if (persisted) {
          // 読み込み前の操作（読み込み中に描き始めたストロークなど）の元に戻す情報は、
          // 読み込んだプロジェクトと対応しないので捨てる
          // （残すと、元に戻したときに読み込んだレイヤーが「追加されたもの」として消える）
          clearSnapshot();
        }
        return {
          ...currentState,
          ...persisted,
          ...(persisted ? { history: [], historyIndex: -1, activeLayerId: null } : {}),
          // 読み込み前に計算された（空の）合成結果が残らないよう、キャッシュを捨てて再描画させる
          compositeCache: null,
          previewVersion: currentState.previewVersion + 1,
        };
      },
      onRehydrateStorage: () => (state, error) => {
        if (error) {
          console.error('[skin-crafter] 保存データを読み込めませんでした', error);
        }
        if (state?.layers && state.layers.length > 0) {
          syncLayersToEngine(state.layers);
        }
      },
    },
  ),
);
