// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost:5173/"}
// マントのパネルの「プレイヤー名から自分のマントを探す」のテスト
import 'fake-indexeddb/auto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

// 画像の読み込み（jsdom には createImageBitmap / canvas が無い）は差し替える
vi.mock('@lib/capeImage', async () => {
  const { createCape } = await import('../../lib/cape');
  return {
    capeFromBlob: vi.fn(async () => {
      const cape = createCape(1);
      cape.data.set([0, 200, 0, 255], 0);
      return cape;
    }),
    capeToPngBlob: vi.fn(async () => new Blob()),
    imageSize: vi.fn(() => ({ width: 1, height: 1 })),
    loadImageFromBlob: vi.fn(),
  };
});

import { CapePanel } from './CapePanel';
import { resetCape, useCapeStore } from '../../stores/capeStore';
import { createCape } from '../../lib/cape';
import { TEXTURE_LOOKUP_URL } from '../../lib/playerTextures';

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const CAPE_HASH = '9e507afc56359978a3eb3e32367042b853cddd0995d17d0da995662913fb00f7';
const texture = (hash: string) => ({ hash, url: `https://textures.minecraft.net/texture/${hash}` });

function mockFetch(relay: (name: string) => Response | Promise<Response>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith(TEXTURE_LOOKUP_URL)) return relay(new URL(url).searchParams.get('name') ?? '');
    if (url.startsWith('https://textures.minecraft.net/texture/')) return new Response('png', { status: 200 });
    throw new Error(`unexpected ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

async function search(name: string) {
  fireEvent.change(screen.getByLabelText('プレイヤー名から自分のマントを探す'), { target: { value: name } });
  fireEvent.click(screen.getByRole('button', { name: '探す' }));
}

beforeAll(() => {
  globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver;
});

beforeEach(() => {
  resetCape(createCape(1));
  useCapeStore.setState({ targetHash: null });
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('プレイヤー名から自分のマントを探す', () => {
  it('マントを読み込み、差し替え先（ハッシュ）に設定する', async () => {
    const fetchMock = mockFetch(() => json(200, { id: 'x', name: 'jeb_', skin: null, cape: texture(CAPE_HASH) }));
    render(<CapePanel />);
    await search('JEB_');

    expect(await screen.findByText('jeb_ のマントを読み込み、差し替え先に設定しました。')).toBeTruthy();
    expect(useCapeStore.getState().targetHash).toBe(CAPE_HASH);
    expect(Array.from(useCapeStore.getState().cape.data.subarray(0, 4))).toEqual([0, 200, 0, 255]);
    expect(fetchMock).toHaveBeenCalledWith(`${TEXTURE_LOOKUP_URL}?name=JEB_`);
    expect(fetchMock).toHaveBeenCalledWith(`https://textures.minecraft.net/texture/${CAPE_HASH}`);
  });

  it('マントを着けていないプレイヤーは、そう案内してマントを変えない', async () => {
    mockFetch(() => json(200, { id: 'x', name: 'Notch', skin: null, cape: null }));
    render(<CapePanel />);
    await search('notch');
    expect(await screen.findByText(/Notch はマントを着けていません/)).toBeTruthy();
    expect(useCapeStore.getState().targetHash).toBeNull();
    expect(useCapeStore.getState().history).toHaveLength(0);
  });

  it('見つからない名前（404）と通信の失敗は、それぞれの案内を出す', async () => {
    mockFetch(() => json(404, { error: 'not_found' }));
    render(<CapePanel />);
    await search('qzx_nobody_9a7k');
    expect(await screen.findByText(/「qzx_nobody_9a7k」というプレイヤーは見つかりませんでした/)).toBeTruthy();

    mockFetch(() => {
      throw new TypeError('Failed to fetch');
    });
    await search('jeb_');
    expect(await screen.findByText(/最長 60 秒/)).toBeTruthy();
  });

  it('入力しただけでは問い合わせない（ボタン・Enter のときだけ）。形の違う名前は送らない', async () => {
    const fetchMock = mockFetch(() => json(200, { id: 'x', name: 'jeb_', skin: null, cape: null }));
    render(<CapePanel />);
    const input = screen.getByLabelText('プレイヤー名から自分のマントを探す');
    fireEvent.change(input, { target: { value: 'jeb_' } });
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    await search('a-b');
    expect(await screen.findByText(/英数字と _ の 3〜16 文字/)).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
