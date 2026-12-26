import { useState, useEffect, useMemo } from 'react';
import { Pencil, Eraser, Square, SquareDashed, Pipette, Undo2, Redo2, Palette, Sparkles, ShieldOff, Shield } from 'lucide-react';
import { Button } from '@components/ui/button';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@components/ui/tooltip';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@components/ui/popover';
import { ColorPicker } from '@components/ui/color-picker';
import { useEditorStore } from '../../stores/editorStore';
import { useCapeStore } from '../../stores/capeStore';
import type { ToolType } from '../../types/editor';
import { rgbaToHex } from '../../types/editor';
import { GenerateOptionsDialog } from './GroupPanel';

export const TOOLS: { type: ToolType; icon: React.ReactNode; label: string; shortcut: string }[] = [
  { type: 'pencil', icon: <Pencil className="h-5 w-5" />, label: 'ペンシル', shortcut: 'P' },
  { type: 'eraser', icon: <Eraser className="h-5 w-5" />, label: '消しゴム', shortcut: 'E' },
  { type: 'rectangle', icon: <Square className="h-5 w-5" />, label: '矩形', shortcut: 'R' },
  { type: 'rectangleEraser', icon: <SquareDashed className="h-5 w-5" />, label: '矩形消しゴム', shortcut: 'Shift+E' },
  { type: 'eyedropper', icon: <Pipette className="h-5 w-5" />, label: 'スポイト', shortcut: 'I' },
];

// ツールバーのボタンの大きさ（狭い画面では小さくする）
const TOOL_BUTTON_CLASS = 'h-9 w-9 shrink-0 sm:h-10 sm:w-10';

const TOOL_SHORTCUTS: Record<string, ToolType | ((shift: boolean) => ToolType)> = {
  p: 'pencil',
  e: (shift) => (shift ? 'rectangleEraser' : 'eraser'),
  r: 'rectangle',
  i: 'eyedropper',
};

export function Toolbar() {
  // Use individual selectors to minimize re-renders
  const activeTool = useEditorStore((state) => state.activeTool);
  const setActiveTool = useEditorStore((state) => state.setActiveTool);
  // 元に戻す・やり直しは、編集中の対象（スキン / マント）の履歴に対して行う
  const isCapeMode = useEditorStore((state) => state.editorMode === 'cape');
  const skinUndo = useEditorStore((state) => state.undo);
  const skinRedo = useEditorStore((state) => state.redo);
  const capeUndo = useCapeStore((state) => state.undo);
  const capeRedo = useCapeStore((state) => state.redo);
  const undo = isCapeMode ? capeUndo : skinUndo;
  const redo = isCapeMode ? capeRedo : skinRedo;
  const skinHistoryLength = useEditorStore((state) => state.history.length);
  const skinHistoryIndex = useEditorStore((state) => state.historyIndex);
  const capeHistoryLength = useCapeStore((state) => state.history.length);
  const capeHistoryIndex = useCapeStore((state) => state.historyIndex);
  const historyLength = isCapeMode ? capeHistoryLength : skinHistoryLength;
  const historyIndex = isCapeMode ? capeHistoryIndex : skinHistoryIndex;
  const activeLayerId = useEditorStore((state) => state.activeLayerId);
  const layers = useEditorStore((state) => state.layers);
  const drawingColor = useEditorStore((state) => state.drawingColor);
  const setDrawingColor = useEditorStore((state) => state.setDrawingColor);
  const generateLayers = useEditorStore((state) => state.generateLayers);
  const preservePixels = useEditorStore((state) => state.preservePixels);
  const togglePreservePixels = useEditorStore((state) => state.togglePreservePixels);

  const [generateDialogOpen, setGenerateDialogOpen] = useState(false);

  // Check if active layer is in direct (multi-color) mode
  const activeLayer = activeLayerId ? layers.find(l => l.id === activeLayerId) : null;
  const isCapeSingleColor = useCapeStore((state) =>
    state.layers.some((l) => l.id === state.activeLayerId && l.layerType === 'singleColor')
  );
  const isDirectMode = isCapeMode ? !isCapeSingleColor : activeLayer?.layerType === 'direct' || layers.length === 0;

  // Check if there are any layers with pixels (for auto-generate button)
  // With the new architecture, we don't have "ungrouped" pixels anymore
  // The auto-generate feature is now only available when importing images
  const hasUngroupedPixels = false; // Disabled in new architecture

  const handleGenerate = (options: { thresholdValue: number; applyNoise: boolean }) => {
    generateLayers({ thresholdValue: options.thresholdValue, applyNoise: options.applyNoise });
  };

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore if typing in an input
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }

      // Tool shortcuts
      if (!e.ctrlKey && !e.metaKey) {
        const tool = TOOL_SHORTCUTS[e.key.toLowerCase()];
        if (tool) {
          // キー入力を消費する（ツール切替で開いたダイアログの入力欄に文字が入らないように）
          e.preventDefault();
          setActiveTool(typeof tool === 'function' ? tool(e.shiftKey) : tool);
        }
      }

      // Undo/Redo（Shift や Caps Lock で key が大文字になっても同じように扱う）
      if (e.ctrlKey || e.metaKey) {
        const key = e.key.toLowerCase();
        if (key === 'z' && !e.shiftKey) {
          e.preventDefault();
          undo();
        } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
          e.preventDefault();
          redo();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [setActiveTool, undo, redo]);

  // historyIndex は最新の履歴エントリの位置（-1 = 履歴なし）。0 のときも 1 件戻せる
  const canUndo = historyIndex >= 0;
  const canRedo = historyIndex < historyLength - 1;

  return (
    <TooltipProvider delayDuration={300}>
      {/* 画面が低いときは縦にスクロールできるようにする（下端の元に戻す・やり直しが隠れないように） */}
      <div className="flex w-12 shrink-0 flex-col items-center gap-1.5 overflow-y-auto border-r border-border bg-card py-3 sm:w-16">
        {TOOLS.map((tool) => (
          <Tooltip key={tool.type}>
            <TooltipTrigger asChild>
              <Button
                variant={activeTool === tool.type ? 'default' : 'ghost'}
                size="icon"
                className={TOOL_BUTTON_CLASS}
                onClick={() => setActiveTool(tool.type)}
              >
                {tool.icon}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">
              <p>{tool.label} ({tool.shortcut})</p>
            </TooltipContent>
          </Tooltip>
        ))}

        <div className="my-1.5 h-px w-8 shrink-0 bg-border sm:w-10" />

        {/* Preserve pixels toggle（スキンのみ） */}
        {!isCapeMode && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant={preservePixels ? 'default' : 'ghost'}
              size="icon"
              className={TOOL_BUTTON_CLASS}
              onClick={togglePreservePixels}
            >
              {preservePixels ? <Shield className="h-5 w-5" /> : <ShieldOff className="h-5 w-5" />}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="right">
            <p>{preservePixels ? '上書き禁止モード (有効)' : '上書き禁止モード (無効)'}</p>
          </TooltipContent>
        </Tooltip>
        )}

        {/* Drawing color picker for direct mode */}
        {isDirectMode && (
          <Popover>
            <Tooltip>
              <TooltipTrigger asChild>
                <PopoverTrigger asChild>
                  <button
                    className={`${TOOL_BUTTON_CLASS} rounded-md border-2 border-border hover:border-muted-foreground transition-colors flex items-center justify-center`}
                    style={{ backgroundColor: rgbaToHex(drawingColor) }}
                  >
                    <Palette className="h-4 w-4 drop-shadow-[0_0_2px_rgba(255,255,255,0.8)]" style={{ color: drawingColor.r + drawingColor.g + drawingColor.b > 380 ? '#000' : '#fff' }} />
                  </button>
                </PopoverTrigger>
              </TooltipTrigger>
              <TooltipContent side="right">
                <p>描画カラー</p>
              </TooltipContent>
            </Tooltip>
            <PopoverContent side="right" className="w-56">
              <div className="space-y-2">
                <p className="text-xs font-medium text-foreground">描画カラー</p>
                <ColorPicker color={drawingColor} onChange={setDrawingColor} />
              </div>
            </PopoverContent>
          </Popover>
        )}

        {hasUngroupedPixels && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className={TOOL_BUTTON_CLASS}
                onClick={() => setGenerateDialogOpen(true)}
              >
                <Sparkles className="h-5 w-5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">
              <p>レイヤーを自動生成</p>
            </TooltipContent>
          </Tooltip>
        )}

        <div className="flex-1 min-h-2" />

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className={TOOL_BUTTON_CLASS}
              onClick={undo}
              disabled={!canUndo}
            >
              <Undo2 className="h-5 w-5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="right">
            <p>元に戻す (Ctrl/⌘+Z)</p>
          </TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className={TOOL_BUTTON_CLASS}
              onClick={redo}
              disabled={!canRedo}
            >
              <Redo2 className="h-5 w-5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="right">
            <p>やり直し (Ctrl/⌘+Y)</p>
          </TooltipContent>
        </Tooltip>
      </div>

      <GenerateOptionsDialog
        open={generateDialogOpen}
        onOpenChange={setGenerateDialogOpen}
        onGenerate={handleGenerate}
        title="レイヤーを自動生成"
        description="ピクセルの色から類似色をグループ化してレイヤーを生成します。"
      />
    </TooltipProvider>
  );
}
