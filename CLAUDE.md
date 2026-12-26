# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## プロジェクト概要

Skin Crafter はブラウザベースの Minecraft スキンエディタ。React SPA として構築されており、64x64 ピクセルのキャンバス上でレイヤー/グループシステムを使って描画し、リアルタイム 3D プレビューで確認できる。UIおよびコード内コメントは日本語。

## コマンド

- `pnpm dev` — 開発サーバー起動
- `pnpm build` — プロダクションビルド（React Router + Vite）
- `pnpm typecheck` — `react-router typegen` 実行後に `tsc`
- `pnpm start` — プロダクションビルドの配信
- `pnpm test` — Vitest で全テストを実行（`pnpm test:watch` で監視モード）
- `pnpm vitest run app/stores/editorStore.test.ts` — 単一ファイルのテスト実行（`-t "テスト名"` で絞り込み）

変更の検証には `pnpm test` と `pnpm typecheck` を使用する。

**テスト:** Vitest（設定は `vitest.config.ts`。React Router プラグインは読み込まない）。テストは対象ファイルの隣に `*.test.ts(x)` として置く。既定の環境は node で、DOM が必要なファイルは先頭に `// @vitest-environment jsdom` を付ける。ストアを読み込むテストでは、Web Worker を起動しないよう `vi.mock('../lib/pixelEngine', () => import('../test/pixelEngineMock'))` で PixelEngine をモックし、`fake-indexeddb/auto` を読み込む。ストアはモジュール単位のシングルトンなので、テストごとに `useEditorStore.setState(useEditorStore.getInitialState(), true)` などで初期化する（永続化・読み込みの検証は `vi.resetModules()` と動的 import を使う。`editorStore.persist.test.ts` を参照）。

## アーキテクチャ

**フレームワーク:** React Router v7（SPAモード、`ssr: false`）+ Vite + Tailwind CSS v4。

**状態管理:** 単一の Zustand ストア（[app/stores/editorStore.ts](app/stores/editorStore.ts)）がエディタの全状態を保持する。レイヤー、グループ、ツール、カラー、履歴（差分ベースの undo/redo）、パレット、3Dプレビュー設定など。

**PixelEngine（Web Worker）:** 重いピクセル操作（合成、ピクセル単位の読み書き）は Web Worker で実行し、UI のレスポンスを維持する。メインスレッド側 API は [app/lib/pixelEngine/index.ts](app/lib/pixelEngine/index.ts)（`getPixelEngine()` でシングルトン取得）、メッセージ型定義は [messages.ts](app/lib/pixelEngine/messages.ts)、Worker 本体は [worker.ts](app/lib/pixelEngine/worker.ts)。通信は `postMessage` によるコマンド/レスポンス方式で、`Uint8ClampedArray` バッファを使用する。ストア側にも並行して `LayerPixels`（`RGBA | null` の2次元配列）を保持し、undo/redo スナップショットおよびシリアライズに使用する。

**二重管理の不変条件:** レイヤーのピクセルはストアの `LayerPixels` と Worker 側バッファの両方に存在する。ストアでレイヤーを変更するアクションは、同時に `getPixelEngine()` 経由で Worker にも反映させる必要がある（`setPixel` などを参照）。片方だけ更新すると 2D キャンバス表示と undo/保存データが食い違う。

**永続化:** Zustand の `persist` ミドルウェアで IndexedDB（DB 名 `skin-crafter`）に保存する（マントは別の DB。下記）。保存対象は `layers` / `layerGroups` / `palette` / `modelType` / `showLayer2` / `preservePixels` のみ（`PersistedState`）。復元後は `syncLayersToEngine` で Worker 側へレイヤーを再投入する。

**スキンデータモデル（[app/types/editor.ts](app/types/editor.ts)）:** 64x64 のスキンは `SkinRegion` エントリ（UV座標付き）に分割される。レイヤー（`Layer`）はグループ（`LayerGroup`）に属し、`singleColor`（ベースカラー＋ノイズ）と `direct`（任意のピクセル色）の2モードをサポート。Steve/Alex モデルの違いは腕の幅のみ（4px vs 3px）。

**レンダリングパイプライン:**
- 2D キャンバス（[Canvas2D.tsx](app/components/editor/Canvas2D.tsx)）— Worker からの合成 `ImageData` を描画し、グリッド/オーバーレイ/ハイライトを [skinRenderer.ts](app/lib/skinRenderer.ts) で重ねる
- 3D プレビュー（[Preview3D.tsx](app/components/editor/Preview3D.tsx)）— React Three Fiber を使用。初期バンドルサイズ削減のため遅延読み込み。Three.js 本体の描画は [Preview3D.client.tsx](app/components/editor/Preview3D.client.tsx) に分離

**レイヤー自動生成（[layerGenerator.ts](app/lib/layerGenerator.ts)）:** 読み込んだスキン画像を、`SKIN_PARTS` の部位ごとに RGB ユークリッド距離で類似色をまとめてレイヤー化する（しきい値は `COLOR_THRESHOLD_PRESETS`）。レイヤーの結合・色による分割・選択範囲による分割・境界ブレンドもここにある。

**スキン画像の読み込み:** PNG のファイルと、プレイヤー名（ヘッダーの [PlayerSkinDialog.tsx](app/components/layout/PlayerSkinDialog.tsx)）のどちらも `loadSkinFromFile` → `loadFromImageData` を通る。古い形式（64×32）は [legacySkin.ts](app/lib/legacySkin.ts) で Minecraft と同じ規則（右腕・右足を左右反転して左に写す）で 64×64 にする。

**マント（[capeStore.ts](app/stores/capeStore.ts)、[cape.ts](app/lib/cape.ts)）:** ヘッダーの「スキン / マント」で編集対象を切り替える（`editorStore.editorMode`、保存しない）。マントはスキンとは独立したストアで、64×32 の整数倍（1〜64 倍）。レイヤー（[capeLayers.ts](app/lib/capeLayers.ts) の `CapeLayer`、`layers` の先頭が手前）ごとに RGBA 配列を持ち、`cape`（`CapeTexture`）はその合成結果で、画面・3D・書き出しはこれを見る。`cape.data` を直接書き換えず、必ずレイヤーを変えること。描画はレイヤーの `data` を直接書き換えて変わった範囲だけ合成し直し、`version` で再描画を知らせる。元に戻すは、レイヤーの一覧の前後（ピクセルは参照）と、変わった矩形の前後だけを記録し、メモリと件数に上限がある。レイヤーの枚数は倍率ごとに上限がある（`maxCapeLayers`）。ノイズの計算（[materialNoise.ts](app/lib/materialNoise.ts)）とレイヤー設定ダイアログ（[LayerSettingsDialog.tsx](app/components/editor/LayerSettingsDialog.tsx)）はスキンと共通。保存は別の IndexedDB（`skin-crafter-cape`、`startCapePersistence`）で、ピクセルの版（`pixelsRevision`）が変わったレイヤーだけを書く。レイヤーの `data` を直接書き換えたら `touchPixels` を呼ぶこと。プロジェクト（JSON）では [capeProject.ts](app/lib/capeProject.ts) が合成結果（`k`）とレイヤー（`kl`）を入れる。2D は [CapeCanvas.tsx](app/components/editor/CapeCanvas.tsx)、操作パネルは [CapePanel.tsx](app/components/editor/CapePanel.tsx)（レイヤーの一覧は [CapeLayerList.tsx](app/components/editor/CapeLayerList.tsx)）、3D はスキンと同じ [Preview3D.client.tsx](app/components/editor/Preview3D.client.tsx) の `BackAccessory`（マント・エリトラ）。Minecraft のキャッシュ内のマントの検索・上書き（Chrome / Edge のみ書き込み可）は [minecraftCapes.ts](app/lib/minecraftCapes.ts)。プレイヤー名からスキン・マントを探す処理は [playerTextures.ts](app/lib/playerTextures.ts) で、Mojang の API はブラウザから呼べない（CORS）ため、別リポジトリの中継 mojang-relay（`https://mojang-relay-olive.vercel.app/api/textures?name=`）を使う。中継は配信元を `skin-crafter.vercel.app`・`bafv4.github.io`・`localhost:5173` に限り（プレビュー配備は不可）、IP ごとに 60 秒で 10 回の回数制限がある（超えると CORS の無い 429 で、ブラウザでは通信の失敗に見える）。独自ヘッダーを付けない単純な GET で、ボタンを押したときだけ呼ぶこと。プレイヤー名が中継と Mojang に送られることは README・アプリ内の説明に書いてある。ツールバーの元に戻す・やり直しは、編集対象の履歴に対して行う。

**UIコンポーネント:** shadcn/ui（new-york スタイル）を [app/components/ui/](app/components/ui/) に配置。エディタ固有のコンポーネントは [app/components/editor/](app/components/editor/)。

**パスエイリアス:** `@components/*` → `./app/components/*`、`@lib/*` → `./app/lib/*`（tsconfig paths）。

## ブランチ運用

作業は `dev` ブランチで行い、コミット・プッシュも `dev` に対して行う。`main` へのプッシュは本番デプロイを伴うため、直接コミットしない。

## デプロイ

Vercel にデプロイ。GitHub の main ブランチにプッシュすると自動でデプロイされる。

加えて [.github/workflows/deploy.yml](.github/workflows/deploy.yml) が main へのプッシュで GitHub Pages にもデプロイする（`build/client` を配信）。型チェック・テストが失敗するとデプロイしない。サブパス配信のため、ビルド時に環境変数 `BASE_PATH`（`/<リポジトリ名>/`）を `vite.config.ts` の `base`（アセットの URL）と `react-router.config.ts` の `basename`（ルーティング）の両方に渡している。アセットや URL を絶対パス `/` 前提で書かないこと。

`Dockerfile` は React Router テンプレートの名残で npm と `package-lock.json` を前提にしており、現状の pnpm 構成では動かない。
