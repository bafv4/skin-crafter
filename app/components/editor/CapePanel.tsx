// マントの操作パネル（大きさ・画像の読み込みと保存・Minecraft への反映）
import { useEffect, useMemo, useRef, useState } from 'react';
import { FilePlus, FolderSearch, HelpCircle, ImagePlus, Download, Upload, Save, Loader2, UserSearch } from 'lucide-react';
import { Button } from '@components/ui/button';
import { Input } from '@components/ui/input';
import { Label } from '@components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@components/ui/select';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@components/ui/alert-dialog';
import { useCapeStore } from '../../stores/capeStore';
import {
  MAX_CAPE_SCALE,
  capeSize,
  createCape,
  downscaleLosesDetail,
  parseTextureHash,
} from '@lib/cape';
import { maxCapeLayers } from '@lib/capeLayers';
import { capeFromBlob, capeToPngBlob, imageSize, loadImageFromBlob } from '@lib/capeImage';
import { downloadBlob } from '@lib/skinRenderer';
import {
  findCapesInDirectory,
  findCapesInFileList,
  hasBackup,
  overwriteCape,
  restoreCape,
  supportsDirectoryWrite,
  type FoundCape,
} from '@lib/minecraftCapes';
import { CapeHelpDialog } from './CapeHelpDialog';
import { CapeLayerList } from './CapeLayerList';
import { LOOKUP_PRIVACY_NOTE, fetchTexture, lookupErrorMessage, lookupPlayerTextures } from '@lib/playerTextures';

const SCALE_OPTIONS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64].filter((n) => n <= MAX_CAPE_SCALE);

function Section({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-b border-border p-3">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold text-muted-foreground">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function ScaleSelect({ value, onChange, label }: { value: number; onChange: (v: number) => void; label: string }) {
  return (
    <Select value={String(value)} onValueChange={(v) => onChange(Number(v))}>
      <SelectTrigger className="h-8 flex-1 text-xs" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {SCALE_OPTIONS.map((n) => {
          const { width, height } = capeSize(n);
          return (
            <SelectItem key={n} value={String(n)} className="text-xs">
              {n}x（{width}×{height}）
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}

function shortHash(name: string) {
  return name.length > 16 ? `${name.slice(0, 8)}…${name.slice(-6)}` : name;
}

function FoundCapeItem({
  found,
  isTarget,
  onLoad,
  onTarget,
  onStatus,
}: {
  found: FoundCape;
  isTarget: boolean;
  onLoad: () => void;
  onTarget: () => void;
  onStatus: (message: string) => void;
}) {
  const cape = useCapeStore((s) => s.cape);
  const url = useMemo(() => URL.createObjectURL(found.file), [found.file]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  const [backup, setBackup] = useState(false);
  const [busy, setBusy] = useState(false);
  const writable = !!found.handle;

  useEffect(() => {
    if (writable) void hasBackup(found).then(setBackup);
  }, [found, writable]);

  const overwrite = async () => {
    setBusy(true);
    try {
      const { backupCreated } = await overwriteCape(found, await capeToPngBlob(cape));
      setBackup(true);
      onStatus(`${shortHash(found.name)} を上書きしました${backupCreated ? '（元のファイルは .bak として保存）' : ''}。Minecraft を再起動すると反映されます。`);
    } catch (error) {
      onStatus(`上書きできませんでした: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    setBusy(true);
    try {
      onStatus((await restoreCape(found)) ? `${shortHash(found.name)} を元に戻しました。` : 'バックアップ（.bak）が見つかりません。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className={`flex flex-col gap-1.5 rounded-md border p-2 ${isTarget ? 'border-primary bg-primary/5' : 'border-border'}`}>
      <div className="flex items-center gap-2">
        <img src={url} alt="" className="h-8 w-16 shrink-0 rounded-sm border border-border bg-muted object-contain" style={{ imageRendering: 'pixelated' }} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-mono text-[11px]" title={found.path}>{shortHash(found.name)}</p>
          <p className="text-[10px] text-muted-foreground">
            {found.width}×{found.height}・{new Date(found.lastModified).toLocaleDateString()}
            {isTarget && <span className="ml-1 font-medium text-primary">差し替え先</span>}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-1">
        <Button variant="outline" size="sm" className="h-6 px-2 text-[11px]" onClick={onLoad}>
          編集に読み込む
        </Button>
        {!isTarget && (
          <Button variant="outline" size="sm" className="h-6 px-2 text-[11px]" onClick={onTarget}>
            差し替え先にする
          </Button>
        )}
        {writable && (
          <Button size="sm" className="h-6 px-2 text-[11px]" onClick={overwrite} disabled={busy}>
            上書き
          </Button>
        )}
        {writable && backup && (
          <Button variant="outline" size="sm" className="h-6 px-2 text-[11px]" onClick={restore} disabled={busy}>
            元に戻す
          </Button>
        )}
      </div>
    </li>
  );
}

export function CapePanel() {
  const cape = useCapeStore((s) => s.cape);
  const targetHash = useCapeStore((s) => s.targetHash);
  const setTargetHash = useCapeStore((s) => s.setTargetHash);
  const replaceCape = useCapeStore((s) => s.replaceCape);
  const setScale = useCapeStore((s) => s.setScale);
  const startPlacing = useCapeStore((s) => s.startPlacing);

  const capeInputRef = useRef<HTMLInputElement>(null);
  const pasteInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const [newScale, setNewScale] = useState(cape.scale);
  const [pendingScale, setPendingScale] = useState(cape.scale);
  const [newDialogOpen, setNewDialogOpen] = useState(false);
  const [lossyScale, setLossyScale] = useState<number | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [found, setFound] = useState<FoundCape[] | null>(null);
  const [hashInput, setHashInput] = useState(targetHash ?? '');
  const [playerName, setPlayerName] = useState('');
  const [lookingUp, setLookingUp] = useState(false);

  useEffect(() => setPendingScale(cape.scale), [cape.scale]);
  useEffect(() => setHashInput(targetHash ?? ''), [targetHash]);
  // 開いたときにフォルダ機能（webkitdirectory）を input に付ける（JSX の属性に型がないため）
  useEffect(() => {
    folderInputRef.current?.setAttribute('webkitdirectory', '');
  }, []);

  const changeScale = (scale: number) => {
    setStatus(setScale(scale) ? null : `${scale}x では、レイヤーは ${maxCapeLayers(scale)} 枚までです。統合か削除で減らしてから変更してください。`);
  };
  const applyScale = () => {
    if (pendingScale === cape.scale) return;
    if (downscaleLosesDetail(cape, pendingScale)) setLossyScale(pendingScale);
    else changeScale(pendingScale);
  };

  const openCapeImage = async (file: File) => {
    const loaded = await capeFromBlob(file);
    if (loaded) {
      replaceCape(loaded);
      setStatus(`${file.name}（${loaded.width}×${loaded.height}）を読み込みました。`);
    } else {
      // マント画像の大きさでなければ、画像として貼る
      await pasteImage(file);
      setStatus(`${file.name} はマント画像の大きさ（64n×32n）ではないため、画像として貼り付けます。`);
    }
  };

  const pasteImage = async (file: File) => {
    const image = await loadImageFromBlob(file);
    const { width, height } = imageSize(image);
    startPlacing(image, width, height, file.name);
  };

  const saveTo = async (name: string) => downloadBlob(await capeToPngBlob(cape), name);
  // Minecraft のキャッシュは拡張子なしのハッシュ名。PNG のまま保存するとブラウザが「.png」を付けるので、
  // 種類を指定しないファイルとして保存する
  const saveForMinecraft = async (hash: string) =>
    downloadBlob(new Blob([await capeToPngBlob(cape)], { type: 'application/octet-stream' }), hash);

  const scanFolder = async () => {
    setStatus(null);
    if (supportsDirectoryWrite()) {
      let dir: FileSystemDirectoryHandle;
      try {
        dir = await (window as unknown as { showDirectoryPicker: (o: object) => Promise<FileSystemDirectoryHandle> })
          .showDirectoryPicker({ id: 'minecraft', mode: 'readwrite' });
      } catch {
        return; // キャンセル
      }
      setScanning(true);
      try {
        setFound(await findCapesInDirectory(dir));
      } finally {
        setScanning(false);
      }
    } else {
      folderInputRef.current?.click();
    }
  };

  // ハッシュのマント画像を textures.minecraft.net から読み込み、差し替え先にする
  const loadTexture = async (hash: string, loadedMessage: string) => {
    setTargetHash(hash);
    try {
      const loaded = await capeFromBlob(await fetchTexture(hash));
      if (!loaded) throw new Error('マント画像の大きさではありません');
      replaceCape(loaded);
      setStatus(loadedMessage);
    } catch (error) {
      setStatus(`マントの画像を読み込めませんでした（${error instanceof Error ? error.message : String(error)}）。差し替え先の名前だけ設定しました。`);
    }
  };

  const loadFromUrl = async () => {
    const hash = parseTextureHash(hashInput);
    if (!hash) {
      setStatus('マントの URL かハッシュ（英数字 40〜64 桁）を入力してください。');
      return;
    }
    await loadTexture(hash, 'マントを読み込み、差し替え先に設定しました。');
  };

  // プレイヤー名から、そのプレイヤーが着けているマントを探す（ボタンを押したときだけ中継に問い合わせる）
  const lookUpPlayer = async () => {
    const name = playerName.trim();
    setLookingUp(true);
    try {
      const result = await lookupPlayerTextures(name);
      if (!result.ok) {
        setStatus(lookupErrorMessage(result.error, name));
        return;
      }
      const { textures } = result;
      if (!textures.cape) {
        setStatus(`${textures.name} はマントを着けていません（持っていない、または非表示にしています）。`);
        return;
      }
      await loadTexture(textures.cape.hash, `${textures.name} のマントを読み込み、差し替え先に設定しました。`);
    } finally {
      setLookingUp(false);
    }
  };

  const loadFound = async (item: FoundCape) => {
    const loaded = await capeFromBlob(item.file);
    if (loaded) {
      replaceCape(loaded);
      setStatus(`${shortHash(item.name)} を読み込みました。`);
    }
  };

  return (
    <div className="flex flex-col">
      <input
        ref={capeInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        aria-label="マント画像を開く"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void openCapeImage(file);
          e.target.value = '';
        }}
      />
      <input
        ref={pasteInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        aria-label="貼る画像"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void pasteImage(file);
          e.target.value = '';
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        className="hidden"
        aria-label="Minecraft のフォルダ"
        onChange={async (e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length === 0) return;
          setScanning(true);
          try {
            setFound(await findCapesInFileList(files));
          } finally {
            setScanning(false);
          }
        }}
      />

      <CapeLayerList />

      <Section title="マント">
        <p className="text-xs text-muted-foreground">
          {cape.width}×{cape.height}（基準 64×32 の {cape.scale} 倍）
        </p>
        <div className="flex items-center gap-1.5">
          <ScaleSelect value={pendingScale} onChange={setPendingScale} label="マントの倍率" />
          <Button variant="outline" size="sm" className="h-8 text-xs" onClick={applyScale} disabled={pendingScale === cape.scale}>
            倍率を変更
          </Button>
        </div>
        <Button variant="outline" size="sm" className="h-8 justify-start text-xs" onClick={() => { setNewScale(cape.scale); setNewDialogOpen(true); }}>
          <FilePlus className="mr-1.5 h-3.5 w-3.5" />
          新しいマント
        </Button>
      </Section>

      <Section title="画像">
        <Button variant="outline" size="sm" className="h-8 justify-start text-xs" onClick={() => capeInputRef.current?.click()}>
          <Upload className="mr-1.5 h-3.5 w-3.5" />
          マント画像を開く
        </Button>
        <Button variant="outline" size="sm" className="h-8 justify-start text-xs" onClick={() => pasteInputRef.current?.click()}>
          <ImagePlus className="mr-1.5 h-3.5 w-3.5" />
          画像を貼る（移動・拡大縮小）
        </Button>
        <Button variant="outline" size="sm" className="h-8 justify-start text-xs" onClick={() => void saveTo('cape.png')}>
          <Download className="mr-1.5 h-3.5 w-3.5" />
          PNG で保存
        </Button>
      </Section>

      <Section
        title="Minecraft に反映"
        action={
          <Button variant="ghost" size="sm" className="h-6 px-1.5 text-[11px]" onClick={() => setHelpOpen(true)}>
            <HelpCircle className="mr-1 h-3 w-3" />
            方法
          </Button>
        }
      >
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            void lookUpPlayer();
          }}
        >
          <Label htmlFor="cape-player-name" className="text-[11px] text-muted-foreground">
            プレイヤー名から自分のマントを探す
          </Label>
          <div className="flex gap-1.5">
            <Input
              id="cape-player-name"
              className="h-8 text-xs"
              placeholder="プレイヤー名（MCID）"
              autoComplete="off"
              spellCheck={false}
              maxLength={16}
              value={playerName}
              onChange={(e) => setPlayerName(e.target.value)}
            />
            <Button type="submit" variant="outline" size="sm" className="h-8 shrink-0 text-xs" disabled={lookingUp || playerName.trim() === ''}>
              {lookingUp ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <UserSearch className="mr-1 h-3.5 w-3.5" />}
              探す
            </Button>
          </div>
          <p className="text-[10px] text-muted-foreground">
            {LOOKUP_PRIVACY_NOTE}
          </p>
        </form>

        <Button variant="outline" size="sm" className="h-8 justify-start text-xs" onClick={() => void scanFolder()} disabled={scanning}>
          {scanning ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <FolderSearch className="mr-1.5 h-3.5 w-3.5" />}
          Minecraft のマントを探す
        </Button>
        <p className="text-[11px] text-muted-foreground">
          .minecraft（または assets）フォルダを選びます。
          {supportsDirectoryWrite() ? 'このブラウザではそのまま上書きできます。' : 'このブラウザでは上書きできないため、「Minecraft 用に保存」したファイルを手で置きます。'}
        </p>
        {found && (
          found.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">マントが見つかりませんでした。.minecraft か assets フォルダを選んでください。</p>
          ) : (
            <ul className="flex max-h-72 flex-col gap-1.5 overflow-y-auto" aria-label="見つかったマント">
              {found.map((item) => (
                <FoundCapeItem
                  key={item.path}
                  found={item}
                  isTarget={item.name === targetHash}
                  onLoad={() => void loadFound(item)}
                  onTarget={() => setTargetHash(item.name)}
                  onStatus={setStatus}
                />
              ))}
            </ul>
          )
        )}

        <Label htmlFor="cape-target-hash" className="mt-1 text-[11px] text-muted-foreground">
          差し替え先（マントの URL またはハッシュ）
        </Label>
        <div className="flex gap-1.5">
          <Input
            id="cape-target-hash"
            className="h-8 font-mono text-[11px]"
            placeholder="textures.minecraft.net/texture/…"
            value={hashInput}
            onChange={(e) => setHashInput(e.target.value)}
          />
          <Button variant="outline" size="sm" className="h-8 shrink-0 text-xs" onClick={() => void loadFromUrl()}>
            読み込む
          </Button>
        </div>
        <Button
          size="sm"
          className="h-8 justify-start text-xs"
          disabled={!targetHash}
          onClick={() => targetHash && void saveForMinecraft(targetHash)}
        >
          <Save className="mr-1.5 h-3.5 w-3.5" />
          Minecraft 用に保存{targetHash ? `（${shortHash(targetHash)}）` : ''}
        </Button>
      </Section>

      {status && (
        <div className="sticky bottom-0 bg-card p-2">
          <p className="rounded-md bg-muted px-2 py-1.5 text-[11px]" role="status">{status}</p>
        </div>
      )}

      <AlertDialog open={newDialogOpen} onOpenChange={setNewDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>新しいマント</AlertDialogTitle>
            <AlertDialogDescription>
              空のマントを作ります（元に戻す（Ctrl/⌘+Z）で今のマントに戻せます）。大きさを選んでください。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <ScaleSelect value={newScale} onChange={setNewScale} label="新しいマントの倍率" />
          <AlertDialogFooter>
            <AlertDialogCancel>キャンセル</AlertDialogCancel>
            <AlertDialogAction onClick={() => replaceCape(createCape(newScale))}>作成</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={lossyScale !== null} onOpenChange={(open) => !open && setLossyScale(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>倍率を下げますか？</AlertDialogTitle>
            <AlertDialogDescription>
              {lossyScale}x に縮小すると細かい部分が失われます（元に戻す（Ctrl/⌘+Z）で戻せます）。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>キャンセル</AlertDialogCancel>
            <AlertDialogAction onClick={() => lossyScale && changeScale(lossyScale)}>縮小する</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <CapeHelpDialog open={helpOpen} onOpenChange={setHelpOpen} />
    </div>
  );
}
