// Minecraft のキャッシュからマントを探す処理のテスト
import { describe, expect, it } from 'vitest';
import { findCapesInFileList, isCandidatePath } from './minecraftCapes';

const CAPE_HASH = '9e507afc56359978a3eb3e32367042b853cddd0995d17d0da995662913fb00f7';
const SKIN_HASH = '7fd9ba42a7c81eeea22f1524271ae85a8e045ce0af5a6ae16c6406ae917e68b5';

// 指定した大きさの PNG の先頭（シグネチャと IHDR）だけを持つファイル
function pngFile(name: string, relativePath: string, width: number, height: number, lastModified = 0): File {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  const file = new File([bytes], name, { lastModified });
  Object.defineProperty(file, 'webkitRelativePath', { value: relativePath });
  return file;
}

describe('isCandidatePath', () => {
  it('ハッシュ名（拡張子なし）のファイルだけを候補にする', () => {
    expect(isCandidatePath(`.minecraft/assets/skins/9e/${CAPE_HASH}`)).toBe(true);
    expect(isCandidatePath(`assets/skinpacks/9e/${CAPE_HASH}`)).toBe(true);
    expect(isCandidatePath(`.minecraft/assets/skins/9e/${CAPE_HASH}.png`)).toBe(false);
    expect(isCandidatePath(`.minecraft/assets/skins/9e/${CAPE_HASH}.bak`)).toBe(false);
    expect(isCandidatePath('.minecraft/options.txt')).toBe(false);
  });

  it('サウンドなどが大量にある objects や、ワールド（saves）の中は探さない', () => {
    expect(isCandidatePath(`.minecraft/assets/objects/9e/${CAPE_HASH}`)).toBe(false);
    expect(isCandidatePath(`.minecraft/saves/world/${CAPE_HASH}`)).toBe(false);
  });
});

describe('findCapesInFileList', () => {
  it('横縦比 2:1（64n×32n）の PNG をマントとして、新しい順に返す', async () => {
    const files = [
      pngFile(CAPE_HASH, `.minecraft/assets/skins/9e/${CAPE_HASH}`, 64, 32, 1000),
      pngFile('a'.repeat(40), `.minecraft/assets/skins/aa/${'a'.repeat(40)}`, 128, 64, 2000),
      pngFile(SKIN_HASH, `.minecraft/assets/skins/7f/${SKIN_HASH}`, 64, 64, 3000), // スキン
      pngFile('b'.repeat(40), `.minecraft/assets/objects/bb/${'b'.repeat(40)}`, 64, 32, 4000), // objects
    ];
    const found = await findCapesInFileList(files);
    expect(found.map((f) => [f.name, f.scale])).toEqual([
      ['a'.repeat(40), 2],
      [CAPE_HASH, 1],
    ]);
    expect(found[1].path).toBe(`.minecraft/assets/skins/9e/${CAPE_HASH}`);
    expect(found[0].handle).toBeUndefined();
  });

  it('PNG でないファイルは無視する', async () => {
    const file = new File([new Uint8Array(40)], CAPE_HASH);
    Object.defineProperty(file, 'webkitRelativePath', { value: `assets/skins/9e/${CAPE_HASH}` });
    expect(await findCapesInFileList([file])).toEqual([]);
  });
});
