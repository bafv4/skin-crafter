// マントのレイヤー（合成・ノイズ・色ごとの分割）
// スキンのレイヤー（64×64、RGBA の 2 次元配列）と違い、マントは最大 4096×2048 になるので、
// レイヤーごとに RGBA を並べた Uint8ClampedArray を持つ。配列の先頭が手前。
import { generateId, type LayerType, type NoiseSettings, type RGBA } from '../types/editor';
import { capeSize, createCape, resizeCape, type CapeTexture, type Rect } from './cape';
import { applyMaterialNoise } from './materialNoise';

// ノイズの設定。強さの符号は向き（スキンと同じ）。grain はノイズの粒の大きさ（マントのピクセル）
export type CapeNoiseSettings = NoiseSettings & { grain?: number };

export interface CapeLayer {
  id: string;
  name: string;
  visible: boolean;
  opacity: number; // 0〜100
  layerType: LayerType;
  baseColor: RGBA;
  noiseSettings: CapeNoiseSettings;
  data: Uint8ClampedArray;
}

// マント 1 枚分のレイヤーの状態
export interface CapeDocument {
  scale: number;
  layers: CapeLayer[];
  activeLayerId: string | null;
}

// レイヤーの枚数と、ピクセルに使うメモリの上限（64 倍のマントは 1 枚 32MB）
export const MAX_CAPE_LAYERS = 50;
export const MAX_CAPE_LAYER_BYTES = 512 * 1024 * 1024;

export function maxCapeLayers(scale: number): number {
  const { width, height } = capeSize(scale);
  return Math.min(MAX_CAPE_LAYERS, Math.floor(MAX_CAPE_LAYER_BYTES / (width * height * 4)));
}

// ピクセルの配列ごとの版。変わったレイヤーだけを保存するために使う。
// 配列を直接書き換えたら touchPixels を呼ぶ（新しい配列には自動で新しい版が付く）
const revisions = new WeakMap<Uint8ClampedArray, number>();
let lastRevision = 0;
export function touchPixels(data: Uint8ClampedArray): void {
  revisions.set(data, ++lastRevision);
}
export function pixelsRevision(data: Uint8ClampedArray): number {
  if (!revisions.has(data)) touchPixels(data);
  return revisions.get(data)!;
}

export function createCapeLayer(scale: number, init: Partial<CapeLayer> = {}): CapeLayer {
  const { width, height } = capeSize(scale);
  return {
    id: generateId(),
    name: 'レイヤー',
    visible: true,
    opacity: 100,
    layerType: 'direct',
    baseColor: { r: 128, g: 128, b: 128, a: 255 },
    noiseSettings: { brightness: 0, hue: 0 },
    ...init,
    data: init.data ?? new Uint8ClampedArray(width * height * 4),
  };
}

// 1 枚の画像を、レイヤー 1 枚のマントにする
export function documentFromCape(cape: CapeTexture): CapeDocument {
  const layer = createCapeLayer(cape.scale, { name: 'レイヤー 1', data: cape.data });
  return { scale: cape.scale, layers: [layer], activeLayerId: layer.id };
}

export function layerTexture(layer: CapeLayer, scale: number): CapeTexture {
  return { scale, ...capeSize(scale), data: layer.data };
}

export function resizeLayers(layers: CapeLayer[], from: number, to: number): CapeLayer[] {
  return layers.map((layer) => ({
    ...layer,
    data: resizeCape(layerTexture(layer, from), to).data,
    noiseSettings: layer.noiseSettings.grain
      ? { ...layer.noiseSettings, grain: Math.max(1, Math.round((layer.noiseSettings.grain * to) / from)) }
      : layer.noiseSettings,
  }));
}

export function isEmptyLayer(layer: CapeLayer): boolean {
  for (let i = 3; i < layer.data.length; i += 4) if (layer.data[i] > 0) return false;
  return true;
}

const asWords = (data: Uint8ClampedArray) => new Uint32Array(data.buffer, data.byteOffset, data.length / 4);

// 表示中のレイヤーを奥から順に重ね、target の rect の範囲だけを描き直す
export function compositeLayers(target: CapeTexture, layers: readonly CapeLayer[], rect?: Rect): void {
  const x0 = Math.max(0, rect?.x ?? 0);
  const y0 = Math.max(0, rect?.y ?? 0);
  const x1 = Math.min(target.width, rect ? rect.x + rect.width : target.width);
  const y1 = Math.min(target.height, rect ? rect.y + rect.height : target.height);
  if (x0 >= x1 || y0 >= y1) return;
  const d = target.data;
  // そのまま写すピクセルは 4 バイトまとめて扱う
  const d32 = asWords(d);
  for (let y = y0; y < y1; y++) d.fill(0, (y * target.width + x0) * 4, (y * target.width + x1) * 4);

  for (let li = layers.length - 1; li >= 0; li--) {
    const layer = layers[li];
    if (!layer.visible || layer.opacity <= 0) continue;
    const s = layer.data;
    const s32 = asWords(s);
    const opacity = layer.opacity / 100;
    for (let y = y0; y < y1; y++) {
      const end = (y * target.width + x1) * 4;
      for (let i = (y * target.width + x0) * 4; i < end; i += 4) {
        if (s[i + 3] === 0) continue;
        const sa = opacity === 1 ? s[i + 3] : Math.round(s[i + 3] * opacity);
        if (sa === 0) continue;
        if (sa === 255 || d[i + 3] === 0) {
          d32[i >> 2] = s32[i >> 2];
          d[i + 3] = sa;
        } else {
          // 半透明どうしの重ね合わせ（Porter-Duff over）。丸めは Uint8ClampedArray に任せる
          const fa = sa / 255;
          const ba = (d[i + 3] / 255) * (1 - fa);
          const oa = d[i + 3] === 255 ? 1 : fa + ba;
          const f = fa / oa;
          const g = 1 - f;
          d[i] = s[i] * f + d[i] * g;
          d[i + 1] = s[i + 1] * f + d[i + 1] * g;
          d[i + 2] = s[i + 2] * f + d[i + 2] * g;
          d[i + 3] = oa * 255;
        }
      }
    }
  }
}

export function composeDocument(doc: Pick<CapeDocument, 'scale' | 'layers'>): CapeTexture {
  const cape = createCape(doc.scale);
  compositeLayers(cape, doc.layers);
  return cape;
}

// 描かれているピクセルだけを、grain 四方の粒ごとに colorAt() の色で塗り替える。変わった範囲を返す
function recolor(data: Uint8ClampedArray, width: number, height: number, grain: number, colorAt: () => RGBA): Rect | null {
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let cy = 0; cy < height; cy += grain) {
    for (let cx = 0; cx < width; cx += grain) {
      let color: RGBA | null = null;
      for (let y = cy; y < Math.min(height, cy + grain); y++) {
        for (let x = cx; x < Math.min(width, cx + grain); x++) {
          const i = (y * width + x) * 4;
          if (data[i + 3] === 0) continue;
          color ??= colorAt();
          data[i] = color.r;
          data[i + 1] = color.g;
          data[i + 2] = color.b;
          data[i + 3] = color.a;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
  }
  return maxX < 0 ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

// 描かれているピクセルを 1 色にする。塗った範囲を返す（基本色を選ぶ間くり返し呼ぶので、粒ごとの recolor より速い専用の処理）
export function fillLayerColor(data: Uint8ClampedArray, scale: number, color: RGBA): Rect | null {
  const { width, height } = capeSize(scale);
  const words = asWords(data);
  const [word] = asWords(new Uint8ClampedArray([color.r, color.g, color.b, color.a]));
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0, i = y * width; x < width; x++, i++) {
      if (data[i * 4 + 3] === 0) continue;
      words[i] = word;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      maxY = y;
    }
  }
  return maxX < 0 ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

// 粒が多いとき（高解像度で細かい粒）は、先に作った色から選ぶ。1 粒ずつ計算すると数秒かかるため
const NOISE_SAMPLES = 4096;

// 描かれているピクセルに、基本色から作ったノイズをかける（スキンのノイズと同じ計算）
export function applyLayerNoise(
  data: Uint8ClampedArray,
  scale: number,
  baseColor: RGBA,
  { brightness, hue, material = 'other', grain = scale }: CapeNoiseSettings
): Rect | null {
  const { width, height } = capeSize(scale);
  const size = Math.max(1, Math.round(grain));
  const sample = () =>
    applyMaterialNoise(
      baseColor,
      Math.abs(brightness),
      Math.abs(hue),
      brightness < 0 ? 'negative' : 'positive',
      hue < 0 ? 'negative' : 'positive',
      material
    );
  if ((width / size) * (height / size) <= NOISE_SAMPLES * 4) return recolor(data, width, height, size, sample);
  const colors = Array.from({ length: NOISE_SAMPLES }, sample);
  return recolor(data, width, height, size, () => colors[Math.floor(Math.random() * NOISE_SAMPLES)]);
}

// レイヤーを似た色ごとに分ける。多く使われている色から順に代表色を選び、残りは近い代表色に入れる。
// ピクセルの色は変えないので見た目は変わらない。分けた各レイヤーは単色モードになり、ノイズをかけられる
export function splitLayerByColor(layer: CapeLayer, scale: number, threshold: number, maxPieces: number): CapeLayer[] {
  const { data } = layer;
  // 5 ビット × 3 色の区分ごとの、ピクセル数と色の合計
  const bin = (i: number) => ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
  const count = new Float64Array(32768);
  const sum = new Float64Array(32768 * 3);
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const b = bin(i);
    count[b]++;
    for (let c = 0; c < 3; c++) sum[b * 3 + c] += data[i + c];
  }
  const bins: number[] = [];
  for (let b = 0; b < count.length; b++) if (count[b]) bins.push(b);
  bins.sort((a, b) => count[b] - count[a]);

  const colorOf = (b: number) => [0, 1, 2].map((c) => sum[b * 3 + c] / count[b]);
  const centers: number[][] = [];
  const pieceOf = new Uint8Array(32768);
  for (const b of bins) {
    const color = colorOf(b);
    let best = -1;
    let bestDistance = Infinity;
    centers.forEach((center, k) => {
      const distance = Math.hypot(color[0] - center[0], color[1] - center[1], color[2] - center[2]);
      if (distance < bestDistance) [best, bestDistance] = [k, distance];
    });
    if (best === -1 || (bestDistance > threshold && centers.length < maxPieces)) best = centers.push(color) - 1;
    pieceOf[b] = best;
  }
  if (centers.length < 2) return [];

  const totals = centers.map(() => [0, 0, 0, 0]);
  for (const b of bins) {
    const t = totals[pieceOf[b]];
    for (let c = 0; c < 3; c++) t[c] += sum[b * 3 + c];
    t[3] += count[b];
  }
  const pieces = totals.map((t, k) =>
    createCapeLayer(scale, {
      name: `${layer.name} ${k + 1}`,
      visible: layer.visible,
      opacity: layer.opacity,
      layerType: 'singleColor',
      baseColor: { r: Math.round(t[0] / t[3]), g: Math.round(t[1] / t[3]), b: Math.round(t[2] / t[3]), a: 255 },
    })
  );
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const target = pieces[pieceOf[bin(i)]].data;
    target[i] = data[i];
    target[i + 1] = data[i + 1];
    target[i + 2] = data[i + 2];
    target[i + 3] = data[i + 3];
  }
  return pieces;
}
