// プレイヤー名からテクスチャを調べる処理（中継 mojang-relay）のテスト
import { describe, expect, it, vi } from 'vitest';
import {
  ALLOWED_ORIGINS,
  TEXTURE_LOOKUP_URL,
  isValidPlayerName,
  lookupErrorMessage,
  lookupPlayerTextures,
  type LookupError,
} from './playerTextures';

const CAPE_HASH = '9e507afc56359978a3eb3e32367042b853cddd0995d17d0da995662913fb00f7';
const SKIN_HASH = '7fd9ba42a7c81eeea22f1524271ae85a8e045ce0af5a6ae16c6406ae917e68b5';
const ORIGIN = 'http://localhost:5173';

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

// 中継の実際の応答（jeb_ / Notch）と同じ形
const JEB = {
  id: '853c80ef3c3749fdaa49938b674adae6',
  name: 'jeb_',
  skin: { hash: SKIN_HASH, url: `https://textures.minecraft.net/texture/${SKIN_HASH}`, model: 'classic' },
  cape: { hash: CAPE_HASH, url: `https://textures.minecraft.net/texture/${CAPE_HASH}` },
};
const NOTCH = { ...JEB, id: '069a79f444e94726a5befca90e38aaf5', name: 'Notch', cape: null };

describe('isValidPlayerName', () => {
  it('英数字と _ の 3〜16 文字だけを受け付ける', () => {
    expect(isValidPlayerName('jeb_')).toBe(true);
    expect(isValidPlayerName('A_b9')).toBe(true);
    expect(isValidPlayerName('ab')).toBe(false);
    expect(isValidPlayerName('a'.repeat(17))).toBe(false);
    expect(isValidPlayerName('jeb-')).toBe(false);
    expect(isValidPlayerName('名前')).toBe(false);
  });
});

describe('lookupPlayerTextures', () => {
  it('ヘッダーを付けない単純な GET で、名前を URL に入れて問い合わせる', async () => {
    const fetchImpl = vi.fn(async () => json(200, JEB));
    await lookupPlayerTextures('  jeb_ ', { fetchImpl, origin: ORIGIN });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(`${TEXTURE_LOOKUP_URL}?name=jeb_`);
  });

  it('マントのあるプレイヤーは、マントのハッシュと URL を返す', async () => {
    const result = await lookupPlayerTextures('JEB_', { fetchImpl: async () => json(200, JEB), origin: ORIGIN });
    expect(result).toEqual({
      ok: true,
      textures: expect.objectContaining({ name: 'jeb_', cape: { hash: CAPE_HASH, url: JEB.cape.url } }),
    });
  });

  it('マントを持っていないプレイヤーは cape が null（成功として返る）', async () => {
    const result = await lookupPlayerTextures('Notch', { fetchImpl: async () => json(200, NOTCH), origin: ORIGIN });
    expect(result.ok && result.textures.cape).toBeNull();
  });

  it.each([
    [400, 'invalid_name'],
    [403, 'forbidden_origin'],
    [404, 'not_found'],
    [502, 'upstream_error'],
    [503, 'rate_limited'],
  ] as const)('%i {error: %s} はその種類の失敗として返る', async (status, error) => {
    const result = await lookupPlayerTextures('jeb_', { fetchImpl: async () => json(status, { error }), origin: ORIGIN });
    expect(result).toEqual({ ok: false, error });
  });

  it('通信の失敗（中継の回数制限の 429 は CORS が付かずこう見える）は network', async () => {
    const fetchImpl = async () => {
      throw new TypeError('Failed to fetch');
    };
    expect(await lookupPlayerTextures('jeb_', { fetchImpl, origin: ORIGIN })).toEqual({ ok: false, error: 'network' });
  });

  it('本文が読めない失敗は状態コードで判断し、成功でも形が違えば upstream_error', async () => {
    const text = (status: number) => async () => new Response('Too Many Requests', { status });
    // 429 は中継自身の回数制限（Mojang の回数制限は 503 で返る）
    expect(await lookupPlayerTextures('jeb_', { fetchImpl: text(429), origin: ORIGIN })).toEqual({ ok: false, error: 'too_many_requests' });
    expect(await lookupPlayerTextures('jeb_', { fetchImpl: text(404), origin: ORIGIN })).toEqual({ ok: false, error: 'not_found' });
    expect(await lookupPlayerTextures('jeb_', { fetchImpl: async () => json(200, { foo: 1 }), origin: ORIGIN }))
      .toEqual({ ok: false, error: 'upstream_error' });
  });

  it('形の違う名前と、許可されていない配信元からは問い合わせない（回数制限を使わない）', async () => {
    const fetchImpl = vi.fn(async () => json(200, JEB));
    expect(await lookupPlayerTextures('no', { fetchImpl, origin: ORIGIN })).toEqual({ ok: false, error: 'invalid_name' });
    expect(await lookupPlayerTextures('jeb_', { fetchImpl, origin: 'https://skin-crafter-git-x.vercel.app' }))
      .toEqual({ ok: false, error: 'forbidden_origin' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(ALLOWED_ORIGINS).toEqual(['https://skin-crafter.vercel.app', 'https://bafv4.github.io', 'http://localhost:5173']);
  });
});

describe('lookupErrorMessage', () => {
  it('どの失敗にも案内の文言があり、通信の失敗は最長 60 秒待つよう案内する', () => {
    const errors: LookupError[] = ['invalid_name', 'not_found', 'forbidden_origin', 'rate_limited', 'upstream_error', 'too_many_requests', 'network'];
    for (const error of errors) expect(lookupErrorMessage(error, 'jeb_').length).toBeGreaterThan(10);
    expect(lookupErrorMessage('not_found', 'jeb_')).toContain('jeb_');
    expect(lookupErrorMessage('network', 'jeb_')).toContain('60 秒');
    expect(lookupErrorMessage('too_many_requests', 'jeb_')).toContain('60 秒');
  });
});
