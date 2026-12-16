// マント（Java 版のマント画像）のデータと、画像としての操作
// マント画像は 64×32 を基準とし、その整数倍（倍率 1〜MAX_CAPE_SCALE）の大きさで扱う。
// ピクセルは RGBA を並べた Uint8ClampedArray（ImageData と同じ並び）で持つ。

export const CAPE_BASE_WIDTH = 64;
export const CAPE_BASE_HEIGHT = 32;
export const MAX_CAPE_SCALE = 64; // 4096×2048
export const DEFAULT_CAPE_SCALE = 1;

export interface CapeTexture {
  scale: number;
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

// 基準（64×32）での矩形 [x, y, 幅, 高さ]
export type CapeRect = [number, number, number, number];

export interface CapeRegion {
  key: string;
  label: string;
  rect: CapeRect;
  kind: 'cape' | 'elytra';
}

// マント（10×16×1 の箱）とエリトラ（10×20×2 の箱を左右に反転して使う）の展開図。
// マントは外側（プレイヤーの後ろから見える面）が (1,1)、内側（背中側）が (12,1)
export const CAPE_REGIONS: CapeRegion[] = [
  { key: 'outer', label: '外側', rect: [1, 1, 10, 16], kind: 'cape' },
  { key: 'inner', label: '内側', rect: [12, 1, 10, 16], kind: 'cape' },
  { key: 'right', label: '側面', rect: [0, 1, 1, 16], kind: 'cape' },
  { key: 'left', label: '側面', rect: [11, 1, 1, 16], kind: 'cape' },
  { key: 'top', label: '上', rect: [1, 0, 10, 1], kind: 'cape' },
  { key: 'bottom', label: '下', rect: [11, 0, 10, 1], kind: 'cape' },
  // エリトラの箱は回さずに付くので、(24,2) は体の側、(36,2) が後ろから見える側
  { key: 'elytraOuter', label: 'エリトラ外側', rect: [36, 2, 10, 20], kind: 'elytra' },
  { key: 'elytraInner', label: 'エリトラ内側', rect: [24, 2, 10, 20], kind: 'elytra' },
  { key: 'elytraSide1', label: '', rect: [22, 2, 2, 20], kind: 'elytra' },
  { key: 'elytraSide2', label: '', rect: [34, 2, 2, 20], kind: 'elytra' },
  { key: 'elytraTop', label: '', rect: [24, 0, 10, 2], kind: 'elytra' },
  { key: 'elytraBottom', label: '', rect: [34, 0, 10, 2], kind: 'elytra' },
];

export function capeSize(scale: number): { width: number; height: number } {
  return { width: CAPE_BASE_WIDTH * scale, height: CAPE_BASE_HEIGHT * scale };
}

export function clampCapeScale(scale: number): number {
  return Math.max(1, Math.min(MAX_CAPE_SCALE, Math.round(scale)));
}

export function createCape(scale: number = DEFAULT_CAPE_SCALE): CapeTexture {
  const s = clampCapeScale(scale);
  const { width, height } = capeSize(s);
  return { scale: s, width, height, data: new Uint8ClampedArray(width * height * 4) };
}

// 画像の大きさがマント画像として扱えるか。扱えるなら倍率を返す
// 64n×32n はそのまま、22n×17n（古い形式のマント）は 64n×32n の左上に置いて扱う
export function detectCapeScale(width: number, height: number): { scale: number; legacy: boolean } | null {
  if (width > 0 && width % CAPE_BASE_WIDTH === 0 && height * 2 === width) {
    const scale = width / CAPE_BASE_WIDTH;
    return scale <= MAX_CAPE_SCALE ? { scale, legacy: false } : null;
  }
  if (width > 0 && width % 22 === 0 && height * 22 === width * 17) {
    const scale = width / 22;
    return scale <= MAX_CAPE_SCALE ? { scale, legacy: true } : null;
  }
  return null;
}

// ImageData などの RGBA 配列からマントを作る（大きさが合わなければ null）
export function capeFromPixels(width: number, height: number, pixels: Uint8ClampedArray): CapeTexture | null {
  const detected = detectCapeScale(width, height);
  if (!detected) return null;
  const cape = createCape(detected.scale);
  for (let y = 0; y < height; y++) {
    cape.data.set(pixels.subarray(y * width * 4, (y + 1) * width * 4), y * cape.width * 4);
  }
  return cape;
}

// 倍率を変える。拡大は各ピクセルを複製するので劣化しない。縮小は各ブロックの左上のピクセルを使う
export function resizeCape(cape: CapeTexture, newScale: number): CapeTexture {
  const target = createCape(newScale);
  if (target.scale === cape.scale) {
    target.data.set(cape.data);
    return target;
  }
  const src = new Uint32Array(cape.data.buffer, cape.data.byteOffset, cape.width * cape.height);
  const dst = new Uint32Array(target.data.buffer);
  for (let y = 0; y < target.height; y++) {
    const sy = Math.floor((y * cape.scale) / target.scale);
    const srcRow = sy * cape.width;
    const dstRow = y * target.width;
    for (let x = 0; x < target.width; x++) {
      dst[dstRow + x] = src[srcRow + Math.floor((x * cape.scale) / target.scale)];
    }
  }
  return target;
}

// 倍率を下げると情報が失われるか（各ブロックの中の色がそろっていなければ失われる）
export function downscaleLosesDetail(cape: CapeTexture, newScale: number): boolean {
  if (newScale >= cape.scale) return false;
  return !sameCapeData(resizeCape(resizeCape(cape, newScale), cape.scale), cape);
}

export function sameCapeData(a: CapeTexture, b: CapeTexture): boolean {
  if (a.width !== b.width || a.height !== b.height) return false;
  for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) return false;
  return true;
}

// 基準の矩形をこのマントのピクセル座標にする
export function scaleRect(rect: CapeRect, scale: number): CapeRect {
  return [rect[0] * scale, rect[1] * scale, rect[2] * scale, rect[3] * scale];
}

// 画像（または画像の一部）を置く位置。マントのピクセル座標
export interface Placement {
  x: number;
  y: number;
  width: number;
  height: number;
}

// 画像を矩形の中に収まるように置く（縦横比を保ち、中央に寄せる）。cover なら矩形を覆う
export function fitPlacement(
  imageWidth: number,
  imageHeight: number,
  rect: CapeRect,
  mode: 'contain' | 'cover' | 'stretch' = 'contain'
): Placement {
  const [rx, ry, rw, rh] = rect;
  if (mode === 'stretch' || imageWidth <= 0 || imageHeight <= 0) {
    return { x: rx, y: ry, width: rw, height: rh };
  }
  const ratio = mode === 'contain'
    ? Math.min(rw / imageWidth, rh / imageHeight)
    : Math.max(rw / imageWidth, rh / imageHeight);
  const width = Math.max(1, Math.round(imageWidth * ratio));
  const height = Math.max(1, Math.round(imageHeight * ratio));
  return { x: rx + Math.round((rw - width) / 2), y: ry + Math.round((rh - height) / 2), width, height };
}

// src を dst に重ねる（Porter-Duff over。半透明も合成する）。clip の矩形の外は変えない
export function compositeOver(
  dst: CapeTexture,
  src: Uint8ClampedArray,
  clip: Placement = { x: 0, y: 0, width: dst.width, height: dst.height }
): void {
  const x0 = Math.max(0, clip.x);
  const y0 = Math.max(0, clip.y);
  const x1 = Math.min(dst.width, clip.x + clip.width);
  const y1 = Math.min(dst.height, clip.y + clip.height);
  const d = dst.data;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * dst.width + x) * 4;
      const sa = src[i + 3];
      if (sa === 0) continue;
      if (sa === 255) {
        d[i] = src[i];
        d[i + 1] = src[i + 1];
        d[i + 2] = src[i + 2];
        d[i + 3] = 255;
        continue;
      }
      const fa = sa / 255;
      const ba = d[i + 3] / 255;
      const oa = fa + ba * (1 - fa);
      for (let c = 0; c < 3; c++) {
        d[i + c] = Math.round((src[i + c] * fa + d[i + c] * ba * (1 - fa)) / oa);
      }
      d[i + 3] = Math.round(oa * 255);
    }
  }
}

// PNG の先頭（IHDR）から幅と高さを読む。PNG でなければ null
export function readPngSize(bytes: Uint8Array): { width: number; height: number } | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || signature.some((b, i) => bytes[i] !== b)) return null;
  // IHDR チャンク（長さ 4 バイト + "IHDR" の後に幅・高さ）
  if (String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]) !== 'IHDR') return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

// textures.minecraft.net の URL・ハッシュの入力からハッシュを取り出す
export function parseTextureHash(input: string): string | null {
  const match = input.trim().match(/(?:texture\/)?([0-9a-f]{40,64})\b/i);
  return match ? match[1].toLowerCase() : null;
}

export function textureUrl(hash: string): string {
  // textures.minecraft.net は HTTPS で他のサイトからの読み込み（CORS）を許可している
  return `https://textures.minecraft.net/texture/${hash}`;
}
