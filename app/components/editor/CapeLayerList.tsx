// マントのレイヤー一覧（追加・並べ替え・表示・統合・色で分割・レイヤー設定とノイズ）
import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Eye,
  EyeOff,
  GitMerge,
  GripVertical,
  MoreHorizontal,
  Palette,
  Plus,
  Settings2,
  Split,
  Trash2,
} from 'lucide-react';
import { Button } from '@components/ui/button';
import { Label } from '@components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@components/ui/dropdown-menu';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@components/ui/select';
import { useCapeStore } from '../../stores/capeStore';
import { useEditorStore } from '../../stores/editorStore';
import { maxCapeLayers, type CapeLayer } from '@lib/capeLayers';
import { COLOR_THRESHOLD_PRESETS } from '@lib/layerGenerator';
import { rgbaToHex } from '../../types/editor';
import { InlineNameInput } from './InlineNameInput';
import { LayerSettingsDialog } from './LayerSettingsDialog';

const SPLIT_OPTIONS = [
  { value: COLOR_THRESHOLD_PRESETS.strict, label: '厳密（細かく分ける）' },
  { value: COLOR_THRESHOLD_PRESETS.normal, label: '標準' },
  { value: COLOR_THRESHOLD_PRESETS.loose, label: '緩め' },
  { value: COLOR_THRESHOLD_PRESETS.veryLoose, label: 'とても緩め（大まかに分ける）' },
];

function CapeLayerSettings({ layer, open, onOpenChange }: { layer: CapeLayer | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  const scale = useCapeStore((s) => s.cape.scale);
  const isPickingColor = useCapeStore((s) => layer !== null && s.colorPickLayerId === layer.id);
  const { updateLayer, setBaseColor, applyNoise, resetNoise, startColorPick, commitEdit } = useCapeStore.getState();
  // ノイズの粒の大きさ。既定は 1 マス（64×32 のときの 1 ピクセル）
  const appliedGrain = layer?.noiseSettings.grain ?? scale;
  const [grain, setGrain] = useState(appliedGrain);
  useEffect(() => {
    if (open) setGrain(appliedGrain);
  }, [open, layer?.id, appliedGrain]);

  const id = layer?.id ?? '';
  const grains = [...new Set([1, 2, 4, 8, 16, 32, 64].filter((n) => n < scale).concat(scale, scale * 2, grain))].sort((a, b) => a - b);
  const isDirect = layer?.layerType === 'direct';

  return (
    <LayerSettingsDialog
      open={open}
      onOpenChange={(next) => {
        commitEdit();
        onOpenChange(next);
      }}
      layer={layer}
      isPickingColor={isPickingColor}
      onRename={(name) => updateLayer(id, { name })}
      onTypeChange={(layerType) => updateLayer(id, { layerType })}
      onColorChange={(color) => setBaseColor(id, color, { commit: false })}
      onColorCommit={commitEdit}
      onPickColor={() => startColorPick(id)}
      onOpacityChange={(opacity) => updateLayer(id, { opacity }, { commit: false })}
      onOpacityCommit={commitEdit}
      onApplyNoise={(noise) => applyNoise(id, { ...noise, grain })}
      onResetNoise={() => resetNoise(id)}
      noiseOptions={
        <div className="flex flex-col gap-2">
          <Label className="text-sm">粒の大きさ</Label>
          <Select value={String(grain)} onValueChange={(v) => setGrain(Number(v))} disabled={isDirect}>
            <SelectTrigger aria-label="ノイズの粒の大きさ">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {grains.map((n) => (
                <SelectItem key={n} value={String(n)}>
                  {n}px{n === scale ? '（1マス）' : n === scale * 2 ? '（2マス）' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      }
    />
  );
}

function CapeLayerItem({
  layer,
  index,
  onOpenSettings,
  onOpenSplit,
}: {
  layer: CapeLayer;
  index: number;
  onOpenSettings: () => void;
  onOpenSplit: () => void;
}) {
  const layers = useCapeStore((s) => s.layers);
  const isActive = useCapeStore((s) => s.activeLayerId === layer.id);
  const isFull = useCapeStore((s) => s.layers.length >= maxCapeLayers(s.cape.scale));
  const { setActiveLayer, updateLayer, moveLayer, duplicateLayer, deleteLayer, mergeDown } = useCapeStore.getState();
  const [isRenaming, setIsRenaming] = useState(false);
  const [dropPosition, setDropPosition] = useState<'before' | 'after' | null>(null);

  const below = layers[index + 1];
  const canMerge = below !== undefined && layer.visible && below.visible;

  return (
    <li
      className={`relative flex items-center gap-1 rounded-md border p-1.5 ${
        isActive ? 'border-primary bg-primary/5' : 'border-border bg-card hover:border-muted-foreground/50'
      }`}
      aria-current={isActive || undefined}
      onClick={() => setActiveLayer(layer.id)}
      draggable={!isRenaming}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, layer.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
        e.preventDefault();
        const rect = e.currentTarget.getBoundingClientRect();
        setDropPosition(e.clientY < rect.top + rect.height / 2 ? 'before' : 'after');
      }}
      onDragLeave={() => setDropPosition(null)}
      onDrop={(e) => {
        e.preventDefault();
        const id = e.dataTransfer.getData(DRAG_TYPE);
        const position = dropPosition;
        setDropPosition(null);
        if (!id || id === layer.id || !position) return;
        // 動かすレイヤーを除いた一覧での位置
        const rest = layers.filter((l) => l.id !== id);
        moveLayer(id, rest.indexOf(layer) + (position === 'after' ? 1 : 0));
      }}
    >
      {dropPosition && (
        <div className={`absolute left-0 right-0 h-0.5 rounded-full bg-blue-500 ${dropPosition === 'before' ? '-top-1' : '-bottom-1'}`} />
      )}
      <GripVertical className="h-4 w-4 shrink-0 cursor-grab text-muted-foreground/50" />
      <Button
        variant="ghost"
        size="icon"
        className={`h-6 w-6 shrink-0 ${layer.visible ? '' : 'text-muted-foreground'}`}
        aria-label={layer.visible ? 'レイヤーを非表示' : 'レイヤーを表示'}
        onClick={(e) => {
          e.stopPropagation();
          updateLayer(layer.id, { visible: !layer.visible });
        }}
      >
        {layer.visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
      </Button>
      {layer.layerType === 'singleColor' ? (
        <span className="h-4 w-4 shrink-0 rounded border border-border" style={{ backgroundColor: rgbaToHex(layer.baseColor) }} title="単色モード" />
      ) : (
        <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded bg-gradient-to-br from-red-400 via-green-400 to-blue-400" title="マルチカラーモード">
          <Palette className="h-2.5 w-2.5 text-white" />
        </span>
      )}
      {isRenaming ? (
        <InlineNameInput
          initialName={layer.name}
          onCommit={(name) => updateLayer(layer.id, { name })}
          onClose={() => setIsRenaming(false)}
        />
      ) : (
        <button
          type="button"
          className="min-w-0 flex-1 truncate text-left text-xs font-medium"
          title="ダブルクリックで名前を変更"
          onDoubleClick={() => setIsRenaming(true)}
        >
          {layer.name}
        </button>
      )}
      <Button
        variant="ghost"
        size="icon"
        className="h-6 w-6 shrink-0"
        aria-label={`「${layer.name}」のレイヤー設定`}
        title="レイヤー設定（単色・不透明度・ノイズ）"
        onClick={onOpenSettings}
      >
        <Settings2 className="h-3.5 w-3.5" />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0" aria-label={`「${layer.name}」のメニュー`} onClick={(e) => e.stopPropagation()}>
            <MoreHorizontal className="h-3.5 w-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
          <DropdownMenuItem disabled={index === 0} onSelect={() => moveLayer(layer.id, index - 1)}>
            <ArrowUp className="h-4 w-4" />
            手前へ
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!below} onSelect={() => moveLayer(layer.id, index + 1)}>
            <ArrowDown className="h-4 w-4" />
            奥へ
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={isFull} onSelect={() => duplicateLayer(layer.id)}>
            <Copy className="h-4 w-4" />
            複製
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!canMerge} onSelect={() => mergeDown(layer.id)}>
            <GitMerge className="h-4 w-4" />
            下のレイヤーに統合
          </DropdownMenuItem>
          <DropdownMenuItem disabled={isFull} onSelect={onOpenSplit}>
            <Split className="h-4 w-4" />
            色で分割…
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="text-destructive" onSelect={() => deleteLayer(layer.id)}>
            <Trash2 className="h-4 w-4" />
            削除
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

const DRAG_TYPE = 'application/x-skin-crafter-cape-layer';

export function CapeLayerList() {
  const layers = useCapeStore((s) => s.layers);
  const max = useCapeStore((s) => maxCapeLayers(s.cape.scale));
  const addLayer = useCapeStore((s) => s.addLayer);
  const splitByColor = useCapeStore((s) => s.splitByColor);
  const [settingsId, setSettingsId] = useState<string | null>(null);
  const [splitId, setSplitId] = useState<string | null>(null);
  const [threshold, setThreshold] = useState<number>(COLOR_THRESHOLD_PRESETS.normal);
  const [splitMessage, setSplitMessage] = useState<string | null>(null);

  const closeSplit = () => {
    setSplitId(null);
    setSplitMessage(null);
  };
  const isFull = layers.length >= max;

  return (
    <section className="flex flex-col gap-2 border-b border-border p-3">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold text-muted-foreground">レイヤー</h3>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-1.5 text-[11px]"
          disabled={isFull}
          onClick={() => addLayer({ baseColor: useEditorStore.getState().drawingColor })}
        >
          <Plus className="mr-1 h-3 w-3" />
          追加
        </Button>
      </div>
      {isFull && (
        <p className="text-[11px] text-muted-foreground">この大きさのマントで使えるレイヤーは {max} 枚までです。</p>
      )}
      {layers.length === 0 ? (
        <p className="text-[11px] text-muted-foreground">レイヤーがありません。描き始めると自動で作られます。</p>
      ) : (
        <ul className="flex flex-col gap-1.5" aria-label="マントのレイヤー（上が手前）">
          {layers.map((layer, index) => (
            <CapeLayerItem
              key={layer.id}
              layer={layer}
              index={index}
              onOpenSettings={() => setSettingsId(layer.id)}
              onOpenSplit={() => setSplitId(layer.id)}
            />
          ))}
        </ul>
      )}

      <CapeLayerSettings
        layer={layers.find((l) => l.id === settingsId) ?? null}
        open={settingsId !== null}
        onOpenChange={(open) => !open && setSettingsId(null)}
      />

      <Dialog open={splitId !== null} onOpenChange={(open) => !open && closeSplit()}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>色で分割</DialogTitle>
            <DialogDescription className="text-left">
              似た色ごとの単色レイヤーに分けます。見た目は変わりません。分けたレイヤーごとに、色を変えたりノイズをかけたりできます。
            </DialogDescription>
          </DialogHeader>
          <Select value={String(threshold)} onValueChange={(v) => setThreshold(Number(v))}>
            <SelectTrigger aria-label="色の分け方">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SPLIT_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={String(o.value)}>{o.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          {splitMessage && <p className="rounded-md bg-muted px-3 py-2 text-xs" role="status">{splitMessage}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={closeSplit}>キャンセル</Button>
            <Button
              onClick={() => {
                if (splitId && splitByColor(splitId, threshold) > 0) closeSplit();
                else setSplitMessage('分けられる色がありませんでした。「厳密」にすると、近い色も分けられます。');
              }}
            >
              分割
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
