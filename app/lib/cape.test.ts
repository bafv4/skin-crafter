// マント画像の操作（大きさ・倍率の変更・画像の配置・PNG の大きさの読み取り）のテスト
import { describe, expect, it } from 'vitest';
import {
  CAPE_REGIONS,
  MAX_CAPE_SCALE,
  capeFromPixels,
  capeSize,
  compositeOver,
  createCape,
  detectCapeScale,
  downscaleLosesDetail,
  fitPlacement,
  parseTextureHash,
  readPngSize,
  resizeCape,
  sameCapeData,
  scaleRect,
  type CapeTexture,
} from './cape';

function setPx(cape: CapeTexture, x: number, y: number, rgba: [number, number, number, number]) {
  cape.data.set(rgba, (y * cape.width + x) * 4);
}
function getPx(cape: CapeTexture, x: number, y: number) {
  return Array.from(cape.data.subarray((y * cape.width + x) * 4, (y * cape.width + x) * 4 + 4));
}

describe('大きさと倍率', () => {
  it('倍率 n のマントは 64n×32n で、上限は 64 倍（4096×2048）', () => {
    expect(capeSize(1)).toEqual({ width: 64, height: 32 });
    expect(capeSize(64)).toEqual({ width: 4096, height: 2048 });
    expect(MAX_CAPE_SCALE).toBe(64);
    expect(createCape(100).scale).toBe(64);
    expect(createCape(0).scale).toBe(1);
  });

  it('64n×32n と 22n×17n（古い形式）を判定し、それ以外は扱わない', () => {
    expect(detectCapeScale(64, 32)).toEqual({ scale: 1, legacy: false });
    expect(detectCapeScale(512, 256)).toEqual({ scale: 8, legacy: false });
    expect(detectCapeScale(22, 17)).toEqual({ scale: 1, legacy: true });
    expect(detectCapeScale(44, 34)).toEqual({ scale: 2, legacy: true });
    expect(detectCapeScale(64, 64)).toBeNull();
    expect(detectCapeScale(100, 50)).toBeNull();
    expect(detectCapeScale(64 * 65, 32 * 65)).toBeNull();
  });

  it('古い形式（22×17）は 64×32 の左上に置いて読み込む', () => {
    const pixels = new Uint8ClampedArray(22 * 17 * 4);
    pixels.set([1, 2, 3, 255], (16 * 22 + 21) * 4); // 右下
    const cape = capeFromPixels(22, 17, pixels)!;
    expect(cape.width).toBe(64);
    expect(getPx(cape, 21, 16)).toEqual([1, 2, 3, 255]);
    expect(getPx(cape, 22, 16)).toEqual([0, 0, 0, 0]);
  });
});

describe('resizeCape', () => {
  it('拡大は各ピクセルを n×n に複製し、元の倍率に戻すと元どおり（劣化しない）', () => {
    const cape = createCape(1);
    setPx(cape, 1, 1, [255, 0, 0, 255]);
    setPx(cape, 63, 31, [0, 0, 255, 128]);
    const big = resizeCape(cape, 3);
    expect(big.width).toBe(192);
    for (const [x, y] of [[3, 3], [5, 5]]) expect(getPx(big, x, y)).toEqual([255, 0, 0, 255]);
    expect(getPx(big, 6, 6)).toEqual([0, 0, 0, 0]);
    expect(getPx(big, 191, 95)).toEqual([0, 0, 255, 128]);
    expect(sameCapeData(resizeCape(big, 1), cape)).toBe(true);
    expect(downscaleLosesDetail(big, 1)).toBe(false);
  });

  it('縮小で細部が失われるときは downscaleLosesDetail が true', () => {
    const cape = createCape(2);
    setPx(cape, 1, 0, [9, 9, 9, 255]); // 2×2 のブロックの中で色がそろっていない
    expect(downscaleLosesDetail(cape, 1)).toBe(true);
    expect(downscaleLosesDetail(cape, 4)).toBe(false);
  });
});

describe('領域と配置', () => {
  it('マントの面とエリトラの領域は 64×32 の中に収まり、マントの外側・内側は 10×16', () => {
    for (const { rect } of CAPE_REGIONS) {
      expect(rect[0] + rect[2]).toBeLessThanOrEqual(64);
      expect(rect[1] + rect[3]).toBeLessThanOrEqual(32);
    }
    expect(CAPE_REGIONS.find((r) => r.key === 'outer')!.rect).toEqual([1, 1, 10, 16]);
    expect(CAPE_REGIONS.find((r) => r.key === 'inner')!.rect).toEqual([12, 1, 10, 16]);
    expect(scaleRect([1, 1, 10, 16], 4)).toEqual([4, 4, 40, 64]);
  });

  it('fitPlacement: 縦横比を保って収める・覆う・引き伸ばす', () => {
    // 横長の画像（200×100）を 10×16 の面に
    expect(fitPlacement(200, 100, [1, 1, 10, 16], 'contain')).toEqual({ x: 1, y: 7, width: 10, height: 5 });
    expect(fitPlacement(200, 100, [1, 1, 10, 16], 'cover')).toEqual({ x: -10, y: 1, width: 32, height: 16 });
    expect(fitPlacement(200, 100, [1, 1, 10, 16], 'stretch')).toEqual({ x: 1, y: 1, width: 10, height: 16 });
  });

  it('compositeOver: 範囲の中だけ重ね、半透明は下の色と合成する', () => {
    const dst = createCape(1);
    setPx(dst, 0, 0, [0, 0, 255, 255]);
    setPx(dst, 5, 5, [0, 0, 255, 255]);
    const src = new Uint8ClampedArray(dst.data.length);
    src.set([255, 0, 0, 128], 0); // (0,0) 半透明の赤
    src.set([255, 0, 0, 255], (5 * 64 + 5) * 4); // (5,5) は範囲外
    compositeOver(dst, src, { x: 0, y: 0, width: 2, height: 2 });
    const [r, , b, a] = getPx(dst, 0, 0);
    expect(a).toBe(255);
    expect(r).toBeGreaterThan(120);
    expect(b).toBeGreaterThan(120);
    expect(getPx(dst, 5, 5)).toEqual([0, 0, 255, 255]);
  });
});

describe('ファイルとハッシュ', () => {
  it('readPngSize: PNG の幅と高さを先頭のバイトだけで読む', () => {
    const bytes = new Uint8Array(24);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(bytes.buffer).setUint32(16, 128);
    new DataView(bytes.buffer).setUint32(20, 64);
    expect(readPngSize(bytes)).toEqual({ width: 128, height: 64 });
    expect(readPngSize(new Uint8Array(24))).toBeNull();
  });

  it('parseTextureHash: URL・ハッシュの入力からハッシュを取り出す', () => {
    const hash = '9e507afc56359978a3eb3e32367042b853cddd0995d17d0da995662913fb00f7';
    expect(parseTextureHash(`http://textures.minecraft.net/texture/${hash}`)).toBe(hash);
    expect(parseTextureHash(`  ${hash.toUpperCase()} `)).toBe(hash);
    expect(parseTextureHash('jeb_')).toBeNull();
  });
});
