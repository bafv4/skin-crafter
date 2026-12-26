// 古い形式（64×32）のスキンを、今の形式（64×64）にする
//
// 2014 年より前の形式には、左腕・左足の絵と、頭以外の外側（レイヤー2）の絵が無い。Minecraft は右腕・右足を
// 左右反転して左腕・左足に使うので、同じ配置で写す。Mojang には今もこの形式のスキンが残っている（Notch など）。
import { SKIN_HEIGHT, SKIN_WIDTH } from '../types/editor';

// 写す矩形: [元の x, 元の y, 移す量 x, 移す量 y, 幅, 高さ]（どれも左右反転して写す）
const MIRRORED_RECTS: [number, number, number, number, number, number][] = [
  // 右足 → 左足（上・下・右・前・左・後ろ）
  [4, 16, 16, 32, 4, 4],
  [8, 16, 16, 32, 4, 4],
  [0, 20, 24, 32, 4, 12],
  [4, 20, 16, 32, 4, 12],
  [8, 20, 8, 32, 4, 12],
  [12, 20, 16, 32, 4, 12],
  // 右腕 → 左腕
  [44, 16, -8, 32, 4, 4],
  [48, 16, -8, 32, 4, 4],
  [40, 20, 0, 32, 4, 12],
  [44, 20, -8, 32, 4, 12],
  [48, 20, -16, 32, 4, 12],
  [52, 20, -8, 32, 4, 12],
];

// 画像の縦横比が古い形式（2:1）か
export function isLegacySkinSize(width: number, height: number): boolean {
  return width > 0 && width === height * 2;
}

// 上半分（64×32）に古い形式の絵が入った 64×64 の RGBA 配列を、今の形式に直す（その場で書き換える）
export function convertLegacySkin(data: Uint8ClampedArray): void {
  const index = (x: number, y: number) => (y * SKIN_WIDTH + x) * 4;

  for (const [sx, sy, dx, dy, w, h] of MIRRORED_RECTS) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const from = index(sx + x, sy + y);
        data.copyWithin(index(sx + dx + (w - 1 - x), sy + dy + y), from, from + 4);
      }
    }
  }

  // 古いスキンには、使わない帽子の領域（右上の 32×16）を不透明な色で塗りつぶしたものがある。
  // Minecraft は、右上の 32×32 に透明な部分が 1 つも無ければ、帽子なしとして扱う
  const half = SKIN_HEIGHT / 2;
  for (let y = 0; y < half; y++) {
    for (let x = SKIN_WIDTH / 2; x < SKIN_WIDTH; x++) {
      if (data[index(x, y) + 3] < 128) return;
    }
  }
  for (let y = 0; y < 16; y++) {
    data.fill(0, index(SKIN_WIDTH / 2, y), index(SKIN_WIDTH - 1, y) + 4);
  }
}
