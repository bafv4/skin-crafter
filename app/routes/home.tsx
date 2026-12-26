import { useState, useEffect, useRef, useCallback, lazy, Suspense } from 'react';
import type { Route } from './+types/home';
import { Header } from '@components/layout/Header';
import { Toolbar } from '@components/editor/Toolbar';
import { Canvas2D } from '@components/editor/Canvas2D';
import { LayerPanel } from '@components/editor/GroupPanel';
import { ResizableHorizontalPanel } from '@components/ui/ResizableHorizontalPanel';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@components/ui/tabs';
import { Grid2X2, Box, Layers, Loader2, Flag } from 'lucide-react';
import { useEditorStore } from '../stores/editorStore';
import { startCapePersistence, useCapeStore } from '../stores/capeStore';
import { CapeCanvas } from '@components/editor/CapeCanvas';
import { CapePanel } from '@components/editor/CapePanel';
import { MOBILE_WIDTH_BREAKPOINT, NARROW_WIDTH_BREAKPOINT, SHORT_HEIGHT_BREAKPOINT } from '@lib/layout';

// Constants for layer panel resizing
const DEFAULT_LAYER_PANEL_WIDTH = 288; // 72 * 4 = 288px (w-72)
const MIN_LAYER_PANEL_WIDTH = 200;
const MAX_LAYER_PANEL_WIDTH = 450;
const RESIZER_WIDTH = 6;

// Lazy load 3D preview to reduce initial bundle size (Three.js is large)
const Preview3D = lazy(() => import('@components/editor/Preview3D').then(m => ({ default: m.Preview3D })));

// Loading fallback for 3D preview
function Preview3DFallback() {
  return (
    <div className="flex h-full items-center justify-center bg-muted/30">
      <div className="flex flex-col items-center gap-2 text-muted-foreground">
        <Loader2 className="h-6 w-6 animate-spin" />
        <span className="text-sm">3Dプレビューを読み込み中...</span>
      </div>
    </div>
  );
}

export function meta({}: Route.MetaArgs) {
  return [
    { title: 'Skin Crafter - Minecraft Skin Editor' },
    { name: 'description', content: 'Create and edit Minecraft skins with an intuitive group-based painting system' },
  ];
}

type LayoutMode = 'wide' | 'compact' | 'mobile';

function useLayoutMode(): LayoutMode {
  const [mode, setMode] = useState<LayoutMode>('wide');

  useEffect(() => {
    const checkSize = () => {
      if (window.innerWidth < MOBILE_WIDTH_BREAKPOINT) {
        setMode('mobile');
      } else if (window.innerWidth < NARROW_WIDTH_BREAKPOINT || window.innerHeight < SHORT_HEIGHT_BREAKPOINT) {
        // Use tab layout if screen is narrow OR short
        setMode('compact');
      } else {
        setMode('wide');
      }
    };

    checkSize();
    window.addEventListener('resize', checkSize);
    return () => window.removeEventListener('resize', checkSize);
  }, []);

  return mode;
}

function Preview3DWithFallback() {
  return (
    <Suspense fallback={<Preview3DFallback />}>
      <Preview3D />
    </Suspense>
  );
}

const TAB_TRIGGER_CLASS = 'gap-1.5 px-3 text-xs';
// 切り替えても状態（開いているダイアログや表示倍率）を保つタブの中身
const KEEP_MOUNTED_TAB_CLASS = 'm-0 flex-1 overflow-hidden data-[state=inactive]:hidden';

// 編集対象（スキン / マント）ごとの 2D キャンバスと、左側のパネル
function EditorCanvas() {
  const mode = useEditorStore((state) => state.editorMode);
  return mode === 'cape' ? <CapeCanvas /> : <Canvas2D />;
}

function SidePanel({ width, fill = false }: { width?: number; fill?: boolean }) {
  const mode = useEditorStore((state) => state.editorMode);
  if (mode === 'skin') return <LayerPanel width={width} fill={fill} />;
  return (
    <div
      className={`h-full overflow-y-auto bg-card ${fill ? 'w-full' : 'border-r border-border'}`}
      style={fill ? undefined : { width }}
    >
      <CapePanel />
    </div>
  );
}

// 2D / 3D（withLayers ならレイヤー・マントのパネルも）をタブで切り替える
function EditorTabs({ withLayers }: { withLayers: boolean }) {
  const [tab, setTab] = useState('canvas');
  const mode = useEditorStore((state) => state.editorMode);
  // レイヤー設定の「キャンバスから取得」中と、マントに画像を貼っている間は 2D キャンバスを表示する（終われば元のタブに戻る）
  const isPickingLayerColor = useEditorStore((state) => state.layerColorPickTarget !== null);
  const isPlacingImage = useCapeStore((state) => state.placing !== null);
  const isPickingCapeColor = useCapeStore((state) => state.colorPickLayerId !== null);
  const needsCanvas = isPickingLayerColor || (mode === 'cape' && (isPlacingImage || isPickingCapeColor));

  return (
    <Tabs
      value={needsCanvas ? 'canvas' : tab}
      onValueChange={setTab}
      className="flex min-w-0 flex-1 flex-col overflow-hidden"
    >
      <div className="flex items-center justify-center border-b border-border bg-card px-2 py-1.5">
        <TabsList className="h-8">
          {withLayers && (
            <TabsTrigger value="layers" className={TAB_TRIGGER_CLASS}>
              {mode === 'cape' ? <Flag className="h-3.5 w-3.5" /> : <Layers className="h-3.5 w-3.5" />}
              {mode === 'cape' ? 'マント' : 'レイヤー'}
            </TabsTrigger>
          )}
          <TabsTrigger value="canvas" className={TAB_TRIGGER_CLASS}>
            <Grid2X2 className="h-3.5 w-3.5" />
            2D
          </TabsTrigger>
          <TabsTrigger value="preview" className={TAB_TRIGGER_CLASS}>
            <Box className="h-3.5 w-3.5" />
            3D
          </TabsTrigger>
        </TabsList>
      </div>
      {withLayers && (
        <TabsContent value="layers" forceMount className={KEEP_MOUNTED_TAB_CLASS}>
          <SidePanel fill />
        </TabsContent>
      )}
      <TabsContent value="canvas" forceMount className={KEEP_MOUNTED_TAB_CLASS}>
        <EditorCanvas />
      </TabsContent>
      <TabsContent value="preview" className="m-0 flex-1 overflow-hidden">
        <Preview3DWithFallback />
      </TabsContent>
    </Tabs>
  );
}

export default function Home() {
  const layoutMode = useLayoutMode();

  // マントの保存・復元（IndexedDB）
  useEffect(() => startCapePersistence(), []);

  // Layer panel resizing state
  const [layerPanelWidth, setLayerPanelWidth] = useState(DEFAULT_LAYER_PANEL_WIDTH);
  const isDraggingLayerPanel = useRef(false);

  const handleLayerPanelMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    isDraggingLayerPanel.current = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const handleMouseMove = (e: MouseEvent) => {
      if (!isDraggingLayerPanel.current) return;
      // Calculate width from the left edge (after toolbar which is 56px = w-14)
      const toolbarWidth = 56;
      const newWidth = e.clientX - toolbarWidth;
      setLayerPanelWidth(Math.max(MIN_LAYER_PANEL_WIDTH, Math.min(MAX_LAYER_PANEL_WIDTH, newWidth)));
    };

    const handleMouseUp = () => {
      isDraggingLayerPanel.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
  }, []);

  return (
    <div className="flex h-screen flex-col overflow-hidden">
      <Header />
      <div className="flex flex-1 overflow-hidden">
        {/* Left: Toolbar */}
        <Toolbar />

        {layoutMode === 'mobile' ? (
          <EditorTabs withLayers />
        ) : (
          <>
            {/* Left-center: Layer Panel with resizer */}
            <div className="flex h-full">
              <SidePanel width={layerPanelWidth} />
              {/* Resizer handle */}
              <div
                className="h-full cursor-col-resize bg-border hover:bg-primary/50 transition-colors flex items-center justify-center"
                style={{ width: RESIZER_WIDTH }}
                onMouseDown={handleLayerPanelMouseDown}
              >
                <div className="h-8 w-1 rounded-full bg-muted-foreground/30" />
              </div>
            </div>

            {/* Right: Canvas and Preview（狭い・低い画面ではタブ、広い画面では左右に並べる） */}
            {layoutMode === 'compact' ? (
              <EditorTabs withLayers={false} />
            ) : (
              <ResizableHorizontalPanel
                leftPanel={<EditorCanvas />}
                rightPanel={<Preview3DWithFallback />}
                leftLabel="2Dキャンバス"
                rightLabel="3Dプレビュー"
                defaultLeftWidth={50}
                minLeftWidth={25}
                maxLeftWidth={75}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}
