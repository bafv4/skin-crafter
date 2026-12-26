// プレイヤー名からスキン・マントのテクスチャを調べる（Mojang API の中継 mojang-relay を使う）
//
// Mojang の API はブラウザからの呼び出し（CORS）を許可していないため、中継を通す。中継の決まり:
// - 独自のヘッダーを付けない単純な GET で呼ぶ（付けると事前確認の OPTIONS が起きる）。認証は無い
// - 許可している配信元は https://skin-crafter.vercel.app、https://bafv4.github.io、http://localhost:5173 だけ
// - 回数制限は IP ごとに 60 秒で 10 回。ボタンを押したときだけ呼ぶ（入力のたびに呼ばない）
// - 回数制限に当たると Access-Control-Allow-Origin の無い 429 が返り、ブラウザでは通信の失敗に見える
// - 200 と 404 は 60 秒キャッシュされる
// プレイヤー名は中継（Vercel）と Mojang に送られる。

import { textureUrl } from './cape';

export const TEXTURE_LOOKUP_URL = 'https://mojang-relay-olive.vercel.app/api/textures';

// 中継が受け付ける配信元。ほかの配信元（Vercel のプレビュー配備など）からの呼び出しは 403 になり、
// その応答には Access-Control-Allow-Origin が無いので、ブラウザでは通信の失敗にしか見えない。先に判定する
export const ALLOWED_ORIGINS = ['https://skin-crafter.vercel.app', 'https://bafv4.github.io', 'http://localhost:5173'];

function currentOrigin(): string | undefined {
  return typeof window === 'undefined' ? undefined : window.location.origin;
}

// Minecraft のプレイヤー名（英数字と _ の 3〜16 文字）
const PLAYER_NAME = /^[A-Za-z0-9_]{3,16}$/;

export function isValidPlayerName(name: string): boolean {
  return PLAYER_NAME.test(name);
}

export interface TextureInfo {
  hash: string;
  url: string;
}

export interface PlayerTextures {
  id: string;
  name: string;
  skin: (TextureInfo & { model: 'classic' | 'slim' }) | null;
  cape: TextureInfo | null;
}

export type LookupError =
  | 'invalid_name' // 名前の形が違う
  | 'not_found' // その名前のプレイヤーがいない
  | 'forbidden_origin' // 許可されていない配信元（プレビュー配備など）
  | 'rate_limited' // Mojang 側の回数制限
  | 'upstream_error' // 中継から Mojang への通信の失敗
  | 'too_many_requests' // 中継の回数制限（429。通常は CORS が無く network に見えるが、読めた場合）
  | 'network'; // 中継に届かない（ブラウザでは中継の回数制限の 429 もここに入る）

export type LookupResult = { ok: true; textures: PlayerTextures } | { ok: false; error: LookupError };

const KNOWN_ERRORS: LookupError[] = ['invalid_name', 'not_found', 'forbidden_origin', 'rate_limited', 'upstream_error'];
const HEX_HASH = /^[0-9a-f]{40,64}$/;

function isTexture(value: unknown): value is TextureInfo {
  const t = value as TextureInfo | null;
  return !!t && typeof t.url === 'string' && typeof t.hash === 'string' && HEX_HASH.test(t.hash);
}

export async function lookupPlayerTextures(
  name: string,
  { fetchImpl = fetch, origin = currentOrigin() }: { fetchImpl?: typeof fetch; origin?: string } = {}
): Promise<LookupResult> {
  const trimmed = name.trim();
  // 形の違う名前・使えない配信元からは送らない（回数制限を無駄に使わないように）
  if (!isValidPlayerName(trimmed)) return { ok: false, error: 'invalid_name' };
  if (origin !== undefined && !ALLOWED_ORIGINS.includes(origin)) return { ok: false, error: 'forbidden_origin' };

  let response: Response;
  try {
    response = await fetchImpl(`${TEXTURE_LOOKUP_URL}?name=${encodeURIComponent(trimmed)}`);
  } catch {
    return { ok: false, error: 'network' };
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // 本文が JSON でなければ、状態コードだけで判断する
  }

  if (response.ok) {
    const data = body as Partial<PlayerTextures> | null;
    if (!data || typeof data.name !== 'string' || typeof data.id !== 'string') return { ok: false, error: 'upstream_error' };
    return {
      ok: true,
      textures: {
        id: data.id,
        name: data.name,
        skin: isTexture(data.skin) ? (data.skin as PlayerTextures['skin']) : null,
        cape: isTexture(data.cape) ? { hash: data.cape.hash, url: data.cape.url } : null,
      },
    };
  }

  const error = (body as { error?: string } | null)?.error;
  if (error && (KNOWN_ERRORS as string[]).includes(error)) return { ok: false, error: error as LookupError };
  if (response.status === 404) return { ok: false, error: 'not_found' };
  if (response.status === 429) return { ok: false, error: 'too_many_requests' };
  if (response.status === 503) return { ok: false, error: 'rate_limited' };
  return { ok: false, error: 'upstream_error' };
}

// テクスチャの画像（PNG）を textures.minecraft.net から取る（こちらはブラウザから直接読める）
export async function fetchTexture(hash: string): Promise<Blob> {
  const response = await fetch(textureUrl(hash));
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.blob();
}

// 名前を入力する画面に添える説明
export const LOOKUP_PRIVACY_NOTE =
  'プレイヤー名は、Mojang への問い合わせを中継するサーバー（Vercel）と Mojang に送られます。';

// 失敗したときに表示する文言
export function lookupErrorMessage(error: LookupError, name: string): string {
  switch (error) {
    case 'invalid_name':
      return 'プレイヤー名は英数字と _ の 3〜16 文字で入力してください。';
    case 'not_found':
      return `「${name}」というプレイヤーは見つかりませんでした。名前を確かめてください。`;
    case 'forbidden_origin':
      return 'このページの配信元からはプレイヤー名で探せません。skin-crafter.vercel.app か bafv4.github.io の Skin Crafter を使ってください。';
    case 'rate_limited':
      return 'Mojang 側の回数制限に当たりました。少し待ってから試し直してください。';
    case 'upstream_error':
      return 'Mojang から情報を取得できませんでした。少し待ってから試し直してください。';
    case 'too_many_requests':
      return '短い間に探しすぎたため、一時的に使えなくなっています。少し（最長 60 秒）待ってから試し直してください。';
    case 'network':
      return '通信できませんでした。短い間に何度も探すと一時的に使えなくなるので、少し（最長 60 秒）待ってから試し直してください。';
  }
}
