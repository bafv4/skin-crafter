// 古い形式（64×32）のスキンの変換のテスト
import { describe, expect, it } from 'vitest';
import { convertLegacySkin, isLegacySkinSize } from './legacySkin';

type Px = [number, number, number, number];
const at = (x: number, y: number) => (y * 64 + x) * 4;
const get = (d: Uint8ClampedArray, x: number, y: number) => Array.from(d.subarray(at(x, y), at(x, y) + 4));

// 上半分の各ピクセルに、座標が分かる色（r=x, g=y）を入れた 64×64
function legacy(alpha: (x: number, y: number) => number = () => 255): Uint8ClampedArray {
  const d = new Uint8ClampedArray(64 * 64 * 4);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 64; x++) d.set([x, y, 7, alpha(x, y)] as Px, at(x, y));
  return d;
}
// 面 [x, y, 幅, 高さ] が、元の面を左右反転したものになっているか
function expectMirrored(d: Uint8ClampedArray, to: number[], from: number[]) {
  const [tx, ty, w, h] = to;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    expect(get(d, tx + x, ty + y)).toEqual([from[0] + (w - 1 - x), from[1] + y, 7, 255]);
  }
}

describe('isLegacySkinSize', () => {
  it('横縦比 2:1 だけが古い形式', () => {
    expect(isLegacySkinSize(64, 32)).toBe(true);
    expect(isLegacySkinSize(128, 64)).toBe(true);
    expect(isLegacySkinSize(64, 64)).toBe(false);
    expect(isLegacySkinSize(0, 0)).toBe(false);
  });
});

describe('convertLegacySkin', () => {
  it('右足・右腕の各面を左右反転して左足・左腕に写す（内側と外側の面は入れ替わる）', () => {
    const d = legacy();
    convertLegacySkin(d);
    // 左足: 前・後ろ・上・下、右の面 ← 右足の左の面、左の面 ← 右足の右の面
    expectMirrored(d, [20, 52, 4, 12], [4, 20]);
    expectMirrored(d, [28, 52, 4, 12], [12, 20]);
    expectMirrored(d, [20, 48, 4, 4], [4, 16]);
    expectMirrored(d, [24, 48, 4, 4], [8, 16]);
    expectMirrored(d, [16, 52, 4, 12], [8, 20]);
    expectMirrored(d, [24, 52, 4, 12], [0, 20]);
    // 左腕
    expectMirrored(d, [36, 52, 4, 12], [44, 20]);
    expectMirrored(d, [44, 52, 4, 12], [52, 20]);
    expectMirrored(d, [36, 48, 4, 4], [44, 16]);
    expectMirrored(d, [40, 48, 4, 4], [48, 16]);
    expectMirrored(d, [32, 52, 4, 12], [48, 20]);
    expectMirrored(d, [40, 52, 4, 12], [40, 20]);
  });

  it('元の上半分（頭・胴体・右腕・右足）と、胴体などの外側の領域（空）は変えない', () => {
    const d = legacy((x, y) => (x >= 32 && y < 16 ? 0 : 255));
    const before = d.slice(0, 64 * 32 * 4);
    convertLegacySkin(d);
    expect(d.slice(0, 64 * 32 * 4)).toEqual(before);
    expect(get(d, 20, 36)).toEqual([0, 0, 0, 0]);
    expect(get(d, 0, 48)).toEqual([0, 0, 0, 0]);
  });

  it('帽子の領域が全部不透明なら帽子なしとして消し、腕は残す。透明な部分があれば帽子を残す', () => {
    const filled = legacy();
    convertLegacySkin(filled);
    expect(get(filled, 32, 0)).toEqual([0, 0, 0, 0]);
    expect(get(filled, 63, 15)).toEqual([0, 0, 0, 0]);
    expect(get(filled, 31, 8)).toEqual([31, 8, 7, 255]);
    expect(get(filled, 44, 20)).toEqual([44, 20, 7, 255]);

    const withHat = legacy((x, y) => (x === 33 && y === 1 ? 0 : 255));
    convertLegacySkin(withHat);
    expect(get(withHat, 40, 8)).toEqual([40, 8, 7, 255]);
  });
});
