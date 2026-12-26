// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost:5173/"}
// プレイヤー名からスキンを読み込むダイアログのテスト
import 'fake-indexeddb/auto';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../../lib/pixelEngine', () => import('../../test/pixelEngineMock'));
// jsdom は画像を読み込めないので、(0,0) だけ赤いスキンを返す
vi.mock('@lib/skinRenderer', () => ({
  loadSkinFromFile: vi.fn(async () => {
    const data = new Uint8ClampedArray(64 * 64 * 4);
    data.set([255, 0, 0, 255], 0);
    return { width: 64, height: 64, data };
  }),
}));

import { PlayerSkinDialog } from './PlayerSkinDialog';
import { useEditorStore } from '../../stores/editorStore';
import { TEXTURE_LOOKUP_URL } from '../../lib/playerTextures';

const HASH = '7fd9ba42a7c81eeea22f1524271ae85a8e045ce0af5a6ae16c6406ae917e68b5';
const s = () => useEditorStore.getState();
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const player = (model: 'classic' | 'slim' | null) => ({
  id: 'x',
  name: 'Tester',
  skin: model && { hash: HASH, url: `https://textures.minecraft.net/texture/${HASH}`, model },
  cape: null,
});

function mockFetch(relay: () => Response | Promise<Response>, textureStatus = 200) {
  const mock = vi.fn(async (input: RequestInfo | URL) =>
    String(input).startsWith(TEXTURE_LOOKUP_URL) ? relay() : new Response('png', { status: textureStatus }));
  vi.stubGlobal('fetch', mock);
  return mock;
}

function Harness() {
  const [open, setOpen] = useState(true);
  return <PlayerSkinDialog open={open} onOpenChange={setOpen} />;
}

function submit(name: string) {
  fireEvent.change(screen.getByLabelText('プレイヤー名（MCID）'), { target: { value: name } });
  fireEvent.click(screen.getByRole('button', { name: '読み込む' }));
}

beforeEach(() => {
  useEditorStore.setState(useEditorStore.getInitialState(), true);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('PlayerSkinDialog', () => {
  it.each([['slim', 'alex'], ['classic', 'steve']] as const)('スキンを読み込み、%s なら %s にして閉じる。元に戻せる', async (model, expected) => {
    s().setModelType(expected === 'alex' ? 'steve' : 'alex');
    const old = s().createLayer('前のレイヤー', { r: 1, g: 2, b: 3, a: 255 });
    const fetchMock = mockFetch(() => json(200, player(model)));
    render(<Harness />);
    submit('Tester');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(s().getComposite()[0][0]).toEqual({ r: 255, g: 0, b: 0, a: 255 });
    expect(s().modelType).toBe(expected);
    expect(fetchMock).toHaveBeenLastCalledWith(`https://textures.minecraft.net/texture/${HASH}`);

    act(() => s().undo());
    expect(s().layers.map((l) => l.id)).toEqual([old]);
  });

  it('既定のスキン（skin が null）・見つからない・画像の取得失敗は案内を出し、スキンを変えない', async () => {
    render(<Harness />);
    mockFetch(() => json(200, player(null)));
    submit('Tester');
    expect(await screen.findByText(/Tester は自分のスキンを設定していません/)).toBeTruthy();

    mockFetch(() => json(404, { error: 'not_found' }));
    submit('nobody_x');
    expect(await screen.findByText(/「nobody_x」というプレイヤーは見つかりませんでした/)).toBeTruthy();

    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockFetch(() => json(200, player('slim')), 500);
    submit('Tester');
    expect(await screen.findByText(/スキンの画像を読み込めませんでした/)).toBeTruthy();

    expect(s().layers).toHaveLength(0);
    expect(s().modelType).toBe('steve');
  });

  it('読み込み中に閉じたら、後から結果が届いてもスキンを置き換えない', async () => {
    let respond!: (r: Response) => void;
    mockFetch(() => new Promise((resolve) => { respond = resolve; }));
    render(<Harness />);
    submit('Tester');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await act(async () => {
      respond(json(200, player('slim')));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(s().layers).toHaveLength(0);
    expect(s().modelType).toBe('steve');
  });
});
