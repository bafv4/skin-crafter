// プレイヤー名からスキンを読み込むダイアログ（Mojang API の中継を使う。lib/playerTextures.ts を参照）
import { useRef, useState } from 'react';
import { Loader2, UserSearch } from 'lucide-react';
import { Button } from '@components/ui/button';
import { Input } from '@components/ui/input';
import { Label } from '@components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@components/ui/dialog';
import { useEditorStore } from '../../stores/editorStore';
import {
  LOOKUP_PRIVACY_NOTE,
  fetchTexture,
  lookupErrorMessage,
  lookupPlayerTextures,
} from '@lib/playerTextures';
import { loadSkinFromFile } from '@lib/skinRenderer';

export function PlayerSkinDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [playerName, setPlayerName] = useState('');
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // 読み込み中に閉じたら、後から届いた結果でスキンを置き換えない
  const requestRef = useRef(0);

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      requestRef.current++;
      setLoading(false);
      setMessage(null);
    }
    onOpenChange(next);
  };

  // ボタン・Enter のときだけ問い合わせる（中継に回数制限があるため）
  const load = async () => {
    const name = playerName.trim();
    const request = ++requestRef.current;
    const isCurrent = () => request === requestRef.current;
    setLoading(true);
    setMessage(null);
    try {
      const result = await lookupPlayerTextures(name);
      if (!isCurrent()) return;
      if (!result.ok) {
        setMessage(lookupErrorMessage(result.error, name));
        return;
      }
      const { textures } = result;
      if (!textures.skin) {
        setMessage(`${textures.name} は自分のスキンを設定していません（Steve や Alex などの既定のスキンです）。`);
        return;
      }
      const imageData = await loadSkinFromFile(await fetchTexture(textures.skin.hash));
      if (!isCurrent()) return;
      const { loadFromImageData, setModelType } = useEditorStore.getState();
      loadFromImageData(imageData);
      setModelType(textures.skin.model === 'slim' ? 'alex' : 'steve');
      handleOpenChange(false);
    } catch (error) {
      console.error('Failed to load player skin:', error);
      if (isCurrent()) setMessage('スキンの画像を読み込めませんでした。少し待ってから試し直してください。');
    } finally {
      if (isCurrent()) setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle>プレイヤー名からスキンを読み込む</DialogTitle>
          <DialogDescription className="text-left">
            そのプレイヤーがいま使っているスキンを読み込み、モデル（Steve / Alex）も合わせます。編集中のスキンは置き換わります（元に戻す（Ctrl/⌘+Z）で戻せます）。
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void load();
          }}
        >
          <Label htmlFor="skin-player-name" className="text-xs text-muted-foreground">
            プレイヤー名（MCID）
          </Label>
          <div className="flex gap-2">
            <Input
              id="skin-player-name"
              autoComplete="off"
              spellCheck={false}
              maxLength={16}
              value={playerName}
              onChange={(e) => setPlayerName(e.target.value)}
            />
            <Button type="submit" className="shrink-0" disabled={loading || playerName.trim() === ''}>
              {loading ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <UserSearch className="mr-1 h-4 w-4" />}
              読み込む
            </Button>
          </div>
          {message && <p className="rounded-md bg-muted px-3 py-2 text-xs" role="status">{message}</p>}
          <p className="text-[11px] text-muted-foreground">{LOOKUP_PRIVACY_NOTE}</p>
        </form>
      </DialogContent>
    </Dialog>
  );
}
