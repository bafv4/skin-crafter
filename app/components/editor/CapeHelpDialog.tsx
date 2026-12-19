// 作ったマントを Minecraft（Java 版）で自分の画面だけに反映する手順
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@components/ui/dialog';

function Code({ children }: { children: React.ReactNode }) {
  return <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">{children}</code>;
}

export function CapeHelpDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-[600px]">
        <DialogHeader>
          <DialogTitle>Minecraft に反映する方法</DialogTitle>
          <DialogDescription className="text-left">
            Java 版は、ダウンロードしたマントの画像をパソコンの中に保存（キャッシュ）しています。この画像を同じ名前で置き換えると、
            <strong>自分の画面でだけ</strong>マントの見た目が変わります。公式のマントを持っているアカウントが必要です。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4 overflow-y-auto pr-1 text-sm">
          <section className="flex flex-col gap-1.5">
            <h3 className="font-semibold">1. .minecraft フォルダを開く</h3>
            <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
              <li>Windows: <Code>%APPDATA%\.minecraft</Code>（Win + R で入力）</li>
              <li>macOS: <Code>~/Library/Application Support/minecraft</Code>（Finder で Shift + Command + G）</li>
              <li>Linux: <Code>~/.minecraft</Code></li>
            </ul>
            <p className="text-xs text-muted-foreground">
              他のランチャー（Prism Launcher など）を使っている場合は、そのランチャーの assets フォルダになります。
            </p>
          </section>

          <section className="flex flex-col gap-1.5">
            <h3 className="font-semibold">2. 差し替えるマントのファイルを見つける</h3>
            <p className="text-muted-foreground">
              いちばん簡単なのは「プレイヤー名から自分のマントを探す」です。いま着けているマントを読み込み、差し替え先（ファイル名）に設定します。
              プレイヤー名は、Mojang への問い合わせを中継するサーバー（Vercel）と Mojang に送られます。
              マントを付け替えた直後は、最長 60 秒ほど前の結果が返ることがあります。
            </p>
            <p className="text-muted-foreground">
              または「Minecraft のマントを探す」で <Code>.minecraft</Code>（または <Code>assets</Code>）フォルダを選ぶと、
              キャッシュの中のマント（横縦比 2:1 の画像）が一覧になります。いま着けているマントは、ゲームで表示したあとに更新されたものです。
            </p>
            <p className="text-muted-foreground">
              手で探す場合は <Code>assets</Code> の中の、ハッシュ（英数字の長い名前・拡張子なし）のファイルです。
              マントの URL（<Code>textures.minecraft.net/texture/…</Code>）の末尾がファイル名になります。
            </p>
          </section>

          <section className="flex flex-col gap-1.5">
            <h3 className="font-semibold">3. 置き換える</h3>
            <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
              <li>
                <strong>Chrome / Edge:</strong> 一覧で「上書き」を押すと、そのまま置き換わります（元のファイルは <Code>&lt;ファイル名&gt;.bak</Code> として残り、「元に戻す」で戻せます）。
              </li>
              <li>
                <strong>Firefox / Safari:</strong> 「Minecraft 用に保存」で、差し替え先と同じ名前（拡張子なし）のファイルが保存されます。
                元のファイルをバックアップしてから、同じフォルダに置いて上書きしてください。
              </li>
            </ul>
          </section>

          <section className="flex flex-col gap-1.5">
            <h3 className="font-semibold">4. Minecraft を再起動する</h3>
            <p className="text-muted-foreground">起動中は画像が読み込み済みなので、ゲームを再起動すると反映されます。</p>
          </section>

          <section className="flex flex-col gap-1.5 rounded-md border border-border p-3">
            <h3 className="font-semibold">注意</h3>
            <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
              <li>見た目が変わるのは自分の画面だけです。他のプレイヤーには元のマントが見えます。</li>
              <li>公式サイトやランチャーでマントを付け替えるとファイル名（ハッシュ）が変わり、元の見た目に戻ります。</li>
              <li>キャッシュが消される（ランチャーの修復など）と、元の画像がダウンロードし直されます。</li>
              <li>高解像度（2x 以上）のマントが通常の Minecraft で正しく表示されるかは確認できていません。まず 1x か 2x で試してください。</li>
              <li>エリトラは、着けているマントの画像（右側の領域）を使います。</li>
            </ul>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
