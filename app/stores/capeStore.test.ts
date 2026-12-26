// @vitest-environment jsdom
// マントの編集（描画・元に戻す・倍率の変更・画像の配置・保存）のテスト
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CAPE_HISTORY_MAX_ENTRIES, resetCape, startCapePersistence, useCapeStore } from './capeStore';
import { createCape } from '../lib/cape';
import { documentFromCape } from '../lib/capeLayers';
import { loadStoredCape, saveStoredCape } from '../lib/capePersistence';
import type { RGBA } from '../types/editor';

const RED: RGBA = { r: 255, g: 0, b: 0, a: 255 };
const BLUE: RGBA = { r: 0, g: 0, b: 255, a: 255 };
const s = () => useCapeStore.getState();
const px = (x: number, y: number) => s().getPixel(x, y);
const TRANSPARENT = { r: 0, g: 0, b: 0, a: 0 };

beforeEach(() => resetCape(createCape(1)));

describe('描画と元に戻す', () => {
  it('1 回のストローク（beginEdit → paint/paintLine → commitEdit）が 1 件の履歴になり、元に戻せる', () => {
    s().beginEdit();
    s().paint(1, 1, RED);
    s().paintLine(1, 1, 5, 1, RED);
    s().commitEdit();
    expect(px(3, 1)).toEqual(RED);
    expect(s().history).toHaveLength(1);

    s().undo();
    expect(px(3, 1)).toEqual(TRANSPARENT);
    s().redo();
    expect(px(5, 1)).toEqual(RED);
  });

  it('paintLine は離れた 2 点の間も途切れずに塗る（太さ size）', () => {
    s().paintLine(0, 0, 10, 10, RED, 2);
    s().commitEdit();
    for (let i = 0; i <= 10; i++) expect(px(i, i)).toEqual(RED);
    expect(px(11, 11)).toEqual(RED); // 太さ 2
  });

  it('fillRect（消しゴムは null）と、マントの外にはみ出した描画', () => {
    s().fillRect(60, 30, 70, 40, BLUE);
    s().commitEdit();
    expect(px(63, 31)).toEqual(BLUE);
    s().fillRect(62, 30, 63, 31, null);
    s().commitEdit();
    expect(px(63, 31)).toEqual(TRANSPARENT);
    expect(px(61, 31)).toEqual(BLUE);
    expect(s().history).toHaveLength(2);
  });

  it('同じ色で塗り直しただけなら履歴を増やさない', () => {
    s().paint(0, 0, RED);
    s().commitEdit();
    s().paint(0, 0, RED);
    s().commitEdit();
    expect(s().history).toHaveLength(1);
  });

  it('元に戻した後に描くと、やり直しの分は消える', () => {
    s().paint(0, 0, RED);
    s().commitEdit();
    s().undo();
    s().paint(1, 0, BLUE);
    s().commitEdit();
    expect(s().history).toHaveLength(1);
    s().redo();
    expect(px(0, 0)).toEqual(TRANSPARENT);
  });

  it(`履歴は最大 ${CAPE_HISTORY_MAX_ENTRIES} 件まで残す`, () => {
    for (let i = 0; i < CAPE_HISTORY_MAX_ENTRIES + 5; i++) {
      s().paint(i % 64, Math.floor(i / 64), RED);
      s().commitEdit();
    }
    expect(s().history).toHaveLength(CAPE_HISTORY_MAX_ENTRIES);
  });
});

describe('倍率の変更・画像の配置', () => {
  it('setScale で大きさが変わり、元に戻すと元の倍率と内容に戻る', () => {
    s().paint(2, 3, RED);
    s().commitEdit();
    s().setScale(4);
    expect(s().cape.width).toBe(256);
    expect(px(8, 12)).toEqual(RED);
    expect(px(11, 15)).toEqual(RED);

    s().undo();
    expect(s().cape.scale).toBe(1);
    expect(px(2, 3)).toEqual(RED);
    s().redo();
    expect(s().cape.scale).toBe(4);
  });

  it('placeImage は指定した範囲だけ重ね、1 件の履歴になる', () => {
    const image = new Uint8ClampedArray(64 * 32 * 4).fill(255);
    s().placeImage(image, { x: 1, y: 1, width: 10, height: 16 });
    expect(px(1, 1)).toEqual({ r: 255, g: 255, b: 255, a: 255 });
    expect(px(0, 0)).toEqual(TRANSPARENT);
    expect(px(11, 1)).toEqual(TRANSPARENT);
    s().undo();
    expect(px(1, 1)).toEqual(TRANSPARENT);
  });

  it('描画の途中で倍率を変えても、描画中の内容は 1 件の履歴として確定される', () => {
    s().paint(0, 0, RED);
    s().setScale(2);
    expect(s().history).toHaveLength(2);
    s().undo();
    s().undo();
    expect(px(0, 0)).toEqual(TRANSPARENT);
  });
});

describe('保存（IndexedDB）', () => {
  afterEach(() => vi.useRealTimers());

  it('保存したマントを読み込める（倍率と内容）', async () => {
    const cape = createCape(2);
    cape.data.set([1, 2, 3, 4], 0);
    await saveStoredCape(documentFromCape(cape));
    const loaded = await loadStoredCape();
    expect(loaded?.scale).toBe(2);
    expect(Array.from(loaded!.layers[0].data.subarray(0, 4))).toEqual([1, 2, 3, 4]);
  });

  it('起動時に保存済みのマントを読み込み、その後の変更を保存する', async () => {
    const saved = createCape(3);
    saved.data.set([9, 9, 9, 255], 0);
    await saveStoredCape(documentFromCape(saved));

    const stop = startCapePersistence();
    await vi.waitFor(() => expect(s().cape.scale).toBe(3));
    expect(px(0, 0)).toEqual({ r: 9, g: 9, b: 9, a: 255 });

    s().paint(1, 0, RED);
    s().commitEdit();
    stop(); // 待っている保存をすぐ行う
    await vi.waitFor(async () => {
      const loaded = await loadStoredCape();
      expect(Array.from(loaded!.layers[0].data.subarray(4, 8))).toEqual([255, 0, 0, 255]);
    });
  });
});
