// @vitest-environment jsdom
// マントのレイヤー（合成・並べ替え・統合・ノイズ・分割・元に戻す・保存）のテスト
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCapeDocument, resetCape, resetCapeDocument, startCapePersistence, useCapeStore } from './capeStore';
import { createCape } from '../lib/cape';
import { composeDocument, createCapeLayer, maxCapeLayers } from '../lib/capeLayers';
import { loadStoredCape, saveStoredCape } from '../lib/capePersistence';
import type { RGBA } from '../types/editor';

const RED: RGBA = { r: 255, g: 0, b: 0, a: 255 };
const BLUE: RGBA = { r: 0, g: 0, b: 255, a: 255 };
const GRAY: RGBA = { r: 128, g: 128, b: 128, a: 255 };
const CLEAR = { r: 0, g: 0, b: 0, a: 0 };
const s = () => useCapeStore.getState();
const px = (x: number, y: number) => s().getPixel(x, y);
const names = () => s().layers.map((l) => l.name);
const draw = (x0: number, y0: number, x1: number, y1: number, c: RGBA | null) => {
  s().fillRect(x0, y0, x1, y1, c);
  s().commitEdit();
};
const snapshot = () => JSON.stringify({
  cape: [s().cape.scale, Array.from(s().cape.data)],
  active: s().activeLayerId,
  layers: s().layers.map(({ data, rev: _rev, ...l }) => [l, Array.from(data)]),
});

beforeEach(() => resetCape(createCape(1)));

describe('重ね合わせ', () => {
  it('選択中のレイヤーにだけ描き、手前のレイヤーが上に見える。消すと奥が見える', () => {
    const back = s().activeLayerId!;
    draw(0, 0, 3, 3, RED);
    const front = s().addLayer({ name: '手前' })!;
    expect(s().layers.map((l) => l.id)).toEqual([front, back]);
    draw(0, 0, 1, 1, BLUE);
    expect([px(0, 0), px(3, 3)]).toEqual([BLUE, RED]);
    draw(0, 0, 0, 0, null);
    expect(px(0, 0)).toEqual(RED);
    s().moveLayer(back, 0);
    expect(px(1, 1)).toEqual(RED);
  });

  it('不透明度と表示を反映する', () => {
    draw(0, 0, 0, 0, RED);
    const id = s().addLayer()!;
    draw(0, 0, 0, 0, BLUE);
    s().updateLayer(id, { opacity: 50 });
    expect(px(0, 0)).toEqual({ r: 127, g: 0, b: 128, a: 255 });
    s().updateLayer(id, { visible: false });
    expect(px(0, 0)).toEqual(RED);
  });

  it('レイヤーが無いときに描くと自動で作る（消しゴムでは作らない）。1 回で元に戻る', () => {
    s().deleteLayer(s().activeLayerId!);
    draw(0, 0, 1, 1, null);
    expect(s().layers).toHaveLength(0);
    draw(0, 0, 1, 1, RED);
    expect([s().layers.length, px(0, 0)]).toEqual([1, RED]);
    s().undo();
    expect([s().layers.length, px(0, 0)]).toEqual([0, CLEAR]);
    s().redo();
    expect(px(0, 0)).toEqual(RED);
  });

  it('画像を貼ると新しいレイヤーになる', () => {
    draw(0, 0, 5, 5, RED);
    const image = new Uint8ClampedArray(64 * 32 * 4).fill(255);
    s().placeImage(image, { x: 1, y: 1, width: 2, height: 2 }, 'logo.png');
    expect(names()[0]).toBe('logo.png');
    expect([px(0, 0), px(1, 1)]).toEqual([RED, { r: 255, g: 255, b: 255, a: 255 }]);
    s().updateLayer(s().layers[0].id, { visible: false });
    expect(px(1, 1)).toEqual(RED);
  });

  it('統合しても見た目は変わらない。非表示のレイヤーとは統合しない', () => {
    draw(0, 0, 3, 3, RED);
    const id = s().addLayer()!;
    draw(1, 1, 5, 5, BLUE);
    s().updateLayer(id, { visible: false });
    s().mergeDown(id);
    expect(s().layers).toHaveLength(2);
    s().updateLayer(id, { visible: true, opacity: 40 });
    const before = Array.from(s().cape.data);
    s().mergeDown(id);
    expect(s().layers).toHaveLength(1);
    expect(Array.from(s().cape.data)).toEqual(before);
  });
});

describe('単色とノイズ', () => {
  const single = () => {
    const id = s().addLayer({ layerType: 'singleColor', baseColor: GRAY })!;
    draw(0, 0, 15, 15, RED); // 渡した色ではなく基本色で描く
    return id;
  };

  it('基本色で描き、基本色を変えると塗り替わる。操作の途中は 1 件の履歴にまとまる', () => {
    const id = single();
    expect(px(0, 0)).toEqual(GRAY);
    const count = s().history.length;
    s().setBaseColor(id, RED, { commit: false });
    s().setBaseColor(id, BLUE, { commit: false });
    s().commitEdit();
    expect([px(5, 5), px(20, 20), s().history.length]).toEqual([BLUE, CLEAR, count + 1]);
    s().undo();
    expect([px(5, 5), s().layers[0].baseColor]).toEqual([GRAY, GRAY]);
  });

  it('ノイズは描いた所だけにかかり、向き（符号）に従い、元に戻す・リセットができる', () => {
    const id = single();
    s().applyNoise(id, { brightness: -10, hue: 0 });
    const values = Array.from({ length: 256 }, (_, i) => px(i % 16, Math.floor(i / 16))!.r);
    expect(new Set(values).size).toBeGreaterThan(5);
    expect(Math.max(...values)).toBeLessThanOrEqual(128);
    expect(px(16, 0)).toEqual(CLEAR);
    expect(s().layers[0].noiseSettings.brightness).toBe(-10);
    s().undo();
    expect([px(3, 3), s().layers[0].noiseSettings.brightness]).toEqual([GRAY, 0]);
    s().redo();
    s().resetNoise(id);
    expect([px(3, 3), s().layers[0].noiseSettings.brightness]).toEqual([GRAY, 0]);
  });

  it('粒の大きさごとに同じ色になる', () => {
    resetCape(createCape(4));
    const id = s().addLayer({ layerType: 'singleColor', baseColor: GRAY })!;
    draw(0, 0, 63, 63, GRAY);
    s().applyNoise(id, { brightness: 20, hue: 0, grain: 4 });
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) expect(px(x, y)).toEqual(px(x - (x % 4), y - (y % 4)));
    expect(new Set(Array.from({ length: 16 }, (_, i) => px(i * 4, 0)!.r)).size).toBeGreaterThan(1);
  });

  it('マルチカラーのレイヤーにはノイズをかけない', () => {
    draw(0, 0, 3, 3, RED);
    s().applyNoise(s().activeLayerId!, { brightness: 20, hue: 0 });
    expect(px(0, 0)).toEqual(RED);
  });

  it('色で分割すると単色レイヤーに分かれ、見た目は変わらない', () => {
    draw(0, 0, 9, 9, RED);
    draw(10, 0, 12, 9, BLUE);
    draw(0, 0, 1, 1, { r: 245, g: 5, b: 5, a: 255 });
    const before = Array.from(s().cape.data);
    expect(s().splitByColor(s().activeLayerId!, 30)).toBe(2);
    expect(s().layers.every((l) => l.layerType === 'singleColor')).toBe(true);
    expect(Array.from(s().cape.data)).toEqual(before);
    expect(s().splitByColor(s().layers[1].id, 30)).toBe(0);
    s().undo();
    expect(s().layers).toHaveLength(1);
  });
});

describe('元に戻す・やり直し', () => {
  it('描画・構造・ノイズ・倍率を混ぜても、どの時点にも正確に戻り、合成結果も一致する', () => {
    const steps: (() => void)[] = [
      () => draw(0, 0, 8, 8, RED),
      () => void s().addLayer({ layerType: 'singleColor', baseColor: BLUE }),
      () => draw(4, 4, 12, 12, RED),
      () => s().applyNoise(s().activeLayerId!, { brightness: 15, hue: 5, material: 'cloth' }),
      () => void s().duplicateLayer(s().activeLayerId!),
      () => draw(0, 0, 2, 2, GRAY),
      () => s().updateLayer(s().activeLayerId!, { opacity: 30 }),
      () => s().moveLayer(s().activeLayerId!, 2),
      () => s().setScale(2) as unknown as void,
      () => draw(3, 3, 20, 20, null),
      () => s().mergeDown(s().layers[0].id),
      () => draw(1, 1, 6, 6, GRAY),
      () => s().deleteLayer(s().activeLayerId!),
      () => s().replaceCape(createCape(1)),
      () => draw(0, 0, 3, 3, BLUE),
    ];
    const states = [snapshot()];
    for (const step of steps) {
      step();
      states.push(snapshot());
      expect(s().history).toHaveLength(states.length - 1);
    }
    for (let round = 0; round < 2; round++) {
      for (let i = steps.length - 1; i >= 0; i--) {
        s().undo();
        expect(JSON.parse(snapshot()).layers).toEqual(JSON.parse(states[i]).layers);
        expect(Array.from(s().cape.data)).toEqual(Array.from(composeDocument(getCapeDocument()).data));
      }
      for (let i = 1; i <= steps.length; i++) {
        s().redo();
        expect(snapshot()).toBe(states[i]);
      }
    }
  });
});

describe('上限と保存', () => {
  it('枚数の上限に達したら追加・複製せず、枚数が多すぎる倍率には変えない', () => {
    expect(maxCapeLayers(64)).toBe(16);
    for (let i = 0; i < 60; i++) s().addLayer();
    expect(s().layers).toHaveLength(50);
    expect(s().addLayer()).toBeNull();
    expect(s().duplicateLayer(s().layers[0].id)).toBeNull();
    expect(s().setScale(64)).toBe(false);
    expect(s().cape.scale).toBe(1);
  });

  it('レイヤーを保存・復元し、消したレイヤーは次の保存で消える', async () => {
    draw(0, 0, 1, 1, RED);
    s().addLayer({ name: '上', layerType: 'singleColor', baseColor: BLUE });
    draw(0, 0, 0, 0, BLUE);
    s().updateLayer(s().activeLayerId!, { opacity: 70 });
    await saveStoredCape(getCapeDocument());
    const strip = (doc: ReturnType<typeof getCapeDocument>) => doc.layers.map(({ rev: _rev, data, ...l }) => ({ ...l, data: Array.from(data) }));
    expect(strip((await loadStoredCape())!)).toEqual(strip(getCapeDocument()));
    s().deleteLayer(s().layers[0].id);
    await saveStoredCape(getCapeDocument());
    expect((await loadStoredCape())!.layers).toHaveLength(1);
  });

  it('レイヤーに対応する前に保存されたマントは、1 枚のレイヤーとして開く', async () => {
    await saveStoredCape({ scale: 1, layers: [], activeLayerId: null });
    const data = new Uint8ClampedArray(64 * 32 * 4).fill(200);
    await new Promise<void>((resolve) => {
      const open = indexedDB.open('skin-crafter-cape', 1);
      open.onsuccess = () => {
        const tx = open.result.transaction('cape', 'readwrite');
        tx.objectStore('cape').delete('document');
        tx.objectStore('cape').put({ width: 64, height: 32, data }, 'current');
        tx.oncomplete = () => resolve();
      };
    });
    const doc = (await loadStoredCape())!;
    expect([doc.layers.length, doc.layers[0].data[0], doc.activeLayerId]).toEqual([1, 200, doc.layers[0].id]);
  });

  it('描画が保存の間隔より長くても、指を離したあとに保存される', async () => {
    resetCapeDocument({ scale: 1, layers: [createCapeLayer(1)], activeLayerId: null });
    await saveStoredCape(getCapeDocument());
    const stop = startCapePersistence();
    await new Promise((r) => setTimeout(r, 50));
    s().setActiveLayer(s().layers[0].id);
    s().paint(0, 0, RED);
    await new Promise((r) => setTimeout(r, 900));
    s().commitEdit();
    stop();
    await vi.waitFor(async () => expect((await loadStoredCape())!.layers[0].data[0]).toBe(255));
  });
});
