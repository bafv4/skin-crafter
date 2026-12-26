// マントの 2D 編集キャンバス
// マント画像（最大 4096×2048）は実寸の canvas に描き、CSS で拡大・縮小して表示する。
// パーツの枠・グリッド・矩形のプレビュー・貼り付け中の画像は、表示領域と同じ大きさの重ね用 canvas に描く。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ZoomIn, ZoomOut, Maximize, Grid3X3, Check, X } from 'lucide-react';
import { Button } from '@components/ui/button';
import { ButtonGroup } from '@components/ui/button-group';
import { Checkbox } from '@components/ui/checkbox';
import { Label } from '@components/ui/label';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@components/ui/tooltip';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@components/ui/select';
import { useEditorStore } from '../../stores/editorStore';
import { useCapeStore, type PlacingImage } from '../../stores/capeStore';
import { CAPE_REGIONS, fitPlacement, scaleRect, type CapeRect, type CapeTexture, type Placement } from '@lib/cape';
import { rasterizePlacement } from '@lib/capeImage';
import { CanvasBackgroundMenu, canvasBackgroundStyle } from './CanvasBackgroundPicker';
import { ViewHint, type HintItem } from './ViewHint';
import { TOOLS } from './Toolbar';

// 表示倍率（画面のピクセル / マントのピクセル）の範囲と、表示領域の余白
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 64;
const FIT_PADDING = 48;
// マントの基準ピクセル（1 マス）が画面でこの大きさ以上ならマス目のグリッドを描く
const GRID_MIN_CELL = 8;
const HANDLE_SIZE = 12;

const HINT_ITEMS: HintItem[] = [
  { keys: ['左ドラッグ'], label: '描画・画像の移動' },
  { keys: ['右ドラッグ'], label: 'キャンバスを移動' },
  { keys: ['ホイール'], label: '拡大・縮小' },
  { keys: TOOLS.map((t) => t.shortcut), label: 'ツール切替' },
];

const REGION_COLORS = {
  cape: 'rgba(59, 130, 246, 0.8)',
  elytra: 'rgba(234, 88, 12, 0.8)',
};

type Point = { x: number; y: number };

type Drag =
  | { mode: 'draw'; last: Point }
  | { mode: 'rect'; start: Point; end: Point }
  | { mode: 'pan'; startClient: Point; startPan: Point }
  | { mode: 'move'; startClient: Point; startPlacement: Placement }
  | { mode: 'resize'; startClient: Point; startPlacement: Placement };

// 画像を貼る位置のプリセット
const PLACE_TARGETS: { label: string; rect: (scale: number) => CapeRect }[] = [
  { label: '外側', rect: (s) => scaleRect(CAPE_REGIONS.find((r) => r.key === 'outer')!.rect, s) },
  { label: '内側', rect: (s) => scaleRect(CAPE_REGIONS.find((r) => r.key === 'inner')!.rect, s) },
  { label: 'エリトラ', rect: (s) => scaleRect(CAPE_REGIONS.find((r) => r.key === 'elytraOuter')!.rect, s) },
  { label: '全体', rect: (s) => [0, 0, 64 * s, 32 * s] },
];

function uploadRect(canvas: HTMLCanvasElement, cape: CapeTexture, x0: number, y0: number, x1: number, y1: number) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const left = Math.max(0, Math.min(x0, x1));
  const top = Math.max(0, Math.min(y0, y1));
  const right = Math.min(cape.width - 1, Math.max(x0, x1));
  const bottom = Math.min(cape.height - 1, Math.max(y0, y1));
  if (left > right || top > bottom) return;
  const w = right - left + 1;
  const h = bottom - top + 1;
  const pixels = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const start = ((top + y) * cape.width + left) * 4;
    pixels.set(cape.data.subarray(start, start + w * 4), y * w * 4);
  }
  ctx.putImageData(new ImageData(pixels, w, h), left, top);
}

function regionAt(cape: CapeTexture, x: number, y: number) {
  return CAPE_REGIONS.find(({ rect }) => {
    const [rx, ry, rw, rh] = scaleRect(rect, cape.scale);
    return x >= rx && y >= ry && x < rx + rw && y < ry + rh;
  });
}

function PlacingBar({ placing, cape }: { placing: PlacingImage; cape: CapeTexture }) {
  const updatePlacing = useCapeStore((s) => s.updatePlacing);
  const cancelPlacing = useCapeStore((s) => s.cancelPlacing);
  const placeImage = useCapeStore((s) => s.placeImage);

  const commit = () => {
    const pixels = rasterizePlacement(placing.image, placing.placement, cape, placing.smooth);
    placeImage(pixels, placing.placement, placing.name);
    cancelPlacing();
  };

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border bg-amber-50 px-4 py-2 text-xs dark:bg-amber-950/40">
      <span className="font-medium">画像を貼る: {placing.name}</span>
      <span className="text-muted-foreground">ドラッグで移動、右下の四角で拡大・縮小</span>
      <div className="flex items-center gap-1">
        <span className="text-muted-foreground">合わせる:</span>
        {PLACE_TARGETS.map((target) => (
          <Button
            key={target.label}
            variant="outline"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => updatePlacing({
              placement: fitPlacement(placing.width, placing.height, target.rect(cape.scale), placing.keepAspect ? 'contain' : 'stretch'),
            })}
          >
            {target.label}
          </Button>
        ))}
      </div>
      <Label className="flex items-center gap-1.5 text-xs font-normal">
        <Checkbox checked={placing.keepAspect} onCheckedChange={(v) => updatePlacing({ keepAspect: v === true })} />
        縦横比を保つ
      </Label>
      <Label className="flex items-center gap-1.5 text-xs font-normal">
        <Checkbox checked={placing.smooth} onCheckedChange={(v) => updatePlacing({ smooth: v === true })} />
        なめらかに拡大縮小
      </Label>
      <span className="tabular-nums text-muted-foreground">
        {placing.placement.width}×{placing.placement.height}（{placing.placement.x}, {placing.placement.y}）
      </span>
      <div className="ml-auto flex gap-1">
        <Button size="sm" className="h-7 px-2 text-xs" onClick={commit}>
          <Check className="mr-1 h-3 w-3" />
          確定
        </Button>
        <Button variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={cancelPlacing}>
          <X className="mr-1 h-3 w-3" />
          キャンセル
        </Button>
      </div>
    </div>
  );
}

export function CapeCanvas() {
  const cape = useCapeStore((s) => s.cape);
  const version = useCapeStore((s) => s.version);
  const placing = useCapeStore((s) => s.placing);
  const activeLayer = useCapeStore((s) => s.layers.find((l) => l.id === s.activeLayerId));
  // レイヤーの基本色をキャンバスから取得している間（クリックで取得、Esc でやめる）
  const pickTarget = useEditorStore((s) => s.layerColorPickTarget);
  const endColorPick = useEditorStore((s) => s.endLayerColorPick);
  const pickLayer = useCapeStore((s) => s.layers.find((l) => l.id === pickTarget));
  const isPicking = pickLayer !== undefined;
  useEffect(() => {
    if (!isPicking) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') endColorPick();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isPicking, endColorPick]);
  const activeTool = useEditorStore((s) => s.activeTool);
  const canvasBackground = useEditorStore((s) => s.canvasBackground);

  const containerRef = useRef<HTMLDivElement>(null);
  const textureRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<Drag | null>(null);
  // 描画中はその場で変わった部分だけ描くので、その版（version）は全体を描き直さない
  const drawnVersionRef = useRef(-1);

  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  // null = 表示領域に合わせる。拡大・縮小の操作をすると数値になる
  const [userZoom, setUserZoom] = useState<number | null>(null);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [showRegions, setShowRegions] = useState(true);
  const [brushSize, setBrushSize] = useState(cape.scale);
  const [hover, setHover] = useState<Point | null>(null);
  const [rectPreview, setRectPreview] = useState<{ start: Point; end: Point } | null>(null);

  // 倍率が変わったら、ブラシを 1 マス（基準の 1 ピクセル）の大きさに戻す
  useEffect(() => setBrushSize(cape.scale), [cape.scale]);

  // 表示領域の大きさ
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setViewport({ width: el.clientWidth, height: el.clientHeight }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const fitZoom = useMemo(() => {
    if (viewport.width === 0) return 1;
    const zoom = Math.min((viewport.width - FIT_PADDING) / cape.width, (viewport.height - FIT_PADDING) / cape.height);
    return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
  }, [viewport, cape.width, cape.height]);
  const zoom = userZoom ?? fitZoom;

  // マントの左上の、表示領域内での位置
  const origin = {
    x: Math.round((viewport.width - cape.width * zoom) / 2 + pan.x),
    y: Math.round((viewport.height - cape.height * zoom) / 2 + pan.y),
  };

  // マントの内容を描く（大きさが変わったとき・元に戻したときなどは全体）
  useEffect(() => {
    const canvas = textureRef.current;
    if (!canvas) return;
    if (canvas.width !== cape.width || canvas.height !== cape.height) {
      canvas.width = cape.width;
      canvas.height = cape.height;
    } else if (version === drawnVersionRef.current) {
      return;
    }
    uploadRect(canvas, cape, 0, 0, cape.width - 1, cape.height - 1);
  }, [cape, version]);

  const toTexture = useCallback((clientX: number, clientY: number): Point => {
    const rect = containerRef.current!.getBoundingClientRect();
    return {
      x: Math.floor((clientX - rect.left - origin.x) / zoom),
      y: Math.floor((clientY - rect.top - origin.y) / zoom),
    };
  }, [origin.x, origin.y, zoom]);

  // 重ね用 canvas（パーツの枠・グリッド・プレビュー・貼り付け中の画像）
  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay || viewport.width === 0) return;
    const dpr = window.devicePixelRatio || 1;
    overlay.width = viewport.width * dpr;
    overlay.height = viewport.height * dpr;
    const ctx = overlay.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, viewport.width, viewport.height);
    const sx = (x: number) => origin.x + x * zoom;
    const sy = (y: number) => origin.y + y * zoom;

    // マス目（基準の 1 ピクセルごと）
    const cell = cape.scale * zoom;
    if (cell >= GRID_MIN_CELL) {
      ctx.strokeStyle = 'rgba(128, 128, 128, 0.25)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i <= 64; i++) {
        const x = Math.round(sx(i * cape.scale)) + 0.5;
        if (x < 0 || x > viewport.width) continue;
        ctx.moveTo(x, Math.max(0, sy(0)));
        ctx.lineTo(x, Math.min(viewport.height, sy(cape.height)));
      }
      for (let i = 0; i <= 32; i++) {
        const y = Math.round(sy(i * cape.scale)) + 0.5;
        if (y < 0 || y > viewport.height) continue;
        ctx.moveTo(Math.max(0, sx(0)), y);
        ctx.lineTo(Math.min(viewport.width, sx(cape.width)), y);
      }
      ctx.stroke();
    }

    // パーツの枠と名前
    if (showRegions) {
      ctx.font = '11px sans-serif';
      ctx.textBaseline = 'top';
      for (const region of CAPE_REGIONS) {
        const [x, y, w, h] = scaleRect(region.rect, cape.scale);
        ctx.strokeStyle = REGION_COLORS[region.kind];
        ctx.lineWidth = 1;
        ctx.strokeRect(Math.round(sx(x)) + 0.5, Math.round(sy(y)) + 0.5, Math.round(w * zoom) - 1, Math.round(h * zoom) - 1);
        // 名前は枠の中に収まるときだけ描く
        if (region.label && ctx.measureText(region.label).width + 6 <= w * zoom && h * zoom > 16) {
          ctx.fillStyle = REGION_COLORS[region.kind];
          ctx.fillText(region.label, sx(x) + 3, sy(y) + 3);
        }
      }
    }

    // カーソル位置のブラシの範囲
    const drawing = activeTool === 'pencil' || activeTool === 'eraser';
    if (hover && drawing && !placing) {
      const offset = Math.floor((brushSize - 1) / 2);
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
      ctx.strokeRect(sx(hover.x - offset) + 0.5, sy(hover.y - offset) + 0.5, brushSize * zoom, brushSize * zoom);
    }

    // 矩形ツールのプレビュー
    if (rectPreview) {
      const x = Math.min(rectPreview.start.x, rectPreview.end.x);
      const y = Math.min(rectPreview.start.y, rectPreview.end.y);
      const w = Math.abs(rectPreview.end.x - rectPreview.start.x) + 1;
      const h = Math.abs(rectPreview.end.y - rectPreview.start.y) + 1;
      ctx.fillStyle = activeTool === 'rectangleEraser' ? 'rgba(255, 255, 255, 0.4)' : 'rgba(59, 130, 246, 0.3)';
      ctx.fillRect(sx(x), sy(y), w * zoom, h * zoom);
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = 'rgba(59, 130, 246, 0.9)';
      ctx.strokeRect(sx(x) + 0.5, sy(y) + 0.5, w * zoom, h * zoom);
      ctx.setLineDash([]);
    }

    // 貼り付け中の画像
    if (placing) {
      const p = placing.placement;
      ctx.save();
      ctx.beginPath();
      ctx.rect(sx(0), sy(0), cape.width * zoom, cape.height * zoom);
      ctx.clip();
      ctx.globalAlpha = 0.85;
      ctx.imageSmoothingEnabled = placing.smooth;
      ctx.drawImage(placing.image, sx(p.x), sy(p.y), p.width * zoom, p.height * zoom);
      ctx.restore();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = 'rgba(234, 88, 12, 1)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(sx(p.x), sy(p.y), p.width * zoom, p.height * zoom);
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(234, 88, 12, 1)';
      ctx.fillRect(sx(p.x + p.width) - HANDLE_SIZE / 2, sy(p.y + p.height) - HANDLE_SIZE / 2, HANDLE_SIZE, HANDLE_SIZE);
    }
  }, [viewport, origin.x, origin.y, zoom, cape, showRegions, hover, brushSize, activeTool, rectPreview, placing]);

  const stampOffset = Math.floor((brushSize - 1) / 2);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const client = { x: e.clientX, y: e.clientY };
    if (e.button === 1 || e.button === 2) {
      e.preventDefault();
      dragRef.current = { mode: 'pan', startClient: client, startPan: pan };
    } else if (e.button !== 0) {
      return;
    } else if (pickLayer) {
      const pos = toTexture(e.clientX, e.clientY);
      const { getPixel, setBaseColor } = useCapeStore.getState();
      const pixel = getPixel(pos.x, pos.y);
      if (pixel && pixel.a > 0) {
        setBaseColor(pickLayer.id, { ...pixel, a: 255 });
        endColorPick();
      }
      return;
    } else if (placing) {
      const rect = containerRef.current!.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const p = placing.placement;
      const handleX = origin.x + (p.x + p.width) * zoom;
      const handleY = origin.y + (p.y + p.height) * zoom;
      if (Math.abs(px - handleX) <= HANDLE_SIZE && Math.abs(py - handleY) <= HANDLE_SIZE) {
        dragRef.current = { mode: 'resize', startClient: client, startPlacement: p };
      } else {
        dragRef.current = { mode: 'move', startClient: client, startPlacement: p };
      }
    } else {
      const pos = toTexture(e.clientX, e.clientY);
      const { getPixel, beginEdit, paint } = useCapeStore.getState();
      if (activeTool === 'eyedropper') {
        const pixel = getPixel(pos.x, pos.y);
        if (pixel && pixel.a > 0) useEditorStore.getState().applyPickedColor(pixel);
        return;
      }
      if (activeTool === 'rectangle' || activeTool === 'rectangleEraser') {
        dragRef.current = { mode: 'rect', start: pos, end: pos };
        setRectPreview({ start: pos, end: pos });
      } else {
        const color = activeTool === 'eraser' ? null : useEditorStore.getState().drawingColor;
        beginEdit();
        paint(pos.x - stampOffset, pos.y - stampOffset, color, brushSize);
        uploadRect(textureRef.current!, useCapeStore.getState().cape, pos.x - stampOffset, pos.y - stampOffset, pos.x - stampOffset + brushSize - 1, pos.y - stampOffset + brushSize - 1);
        drawnVersionRef.current = useCapeStore.getState().version;
        dragRef.current = { mode: 'draw', last: pos };
      }
    }
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pos = toTexture(e.clientX, e.clientY);
    setHover(pos.x >= 0 && pos.y >= 0 && pos.x < cape.width && pos.y < cape.height ? pos : null);
    const drag = dragRef.current;
    if (!drag) return;
    const dx = e.clientX - ('startClient' in drag ? drag.startClient.x : 0);
    const dy = e.clientY - ('startClient' in drag ? drag.startClient.y : 0);
    if (drag.mode === 'pan') {
      setPan({ x: drag.startPan.x + dx, y: drag.startPan.y + dy });
    } else if (drag.mode === 'move') {
      const p = drag.startPlacement;
      useCapeStore.getState().updatePlacing({ placement: { ...p, x: Math.round(p.x + dx / zoom), y: Math.round(p.y + dy / zoom) } });
    } else if (drag.mode === 'resize') {
      const p = drag.startPlacement;
      let width = Math.max(1, Math.round(p.width + dx / zoom));
      let height = Math.max(1, Math.round(p.height + dy / zoom));
      if (placing?.keepAspect) {
        const ratio = p.width / p.height;
        if (width / height > ratio) height = Math.max(1, Math.round(width / ratio));
        else width = Math.max(1, Math.round(height * ratio));
      }
      useCapeStore.getState().updatePlacing({ placement: { ...p, width, height } });
    } else if (drag.mode === 'rect') {
      drag.end = pos;
      setRectPreview({ start: drag.start, end: pos });
    } else if (drag.mode === 'draw') {
      if (pos.x === drag.last.x && pos.y === drag.last.y) return;
      const color = activeTool === 'eraser' ? null : useEditorStore.getState().drawingColor;
      useCapeStore.getState().paintLine(drag.last.x - stampOffset, drag.last.y - stampOffset, pos.x - stampOffset, pos.y - stampOffset, color, brushSize);
      uploadRect(
        textureRef.current!,
        useCapeStore.getState().cape,
        Math.min(drag.last.x, pos.x) - stampOffset,
        Math.min(drag.last.y, pos.y) - stampOffset,
        Math.max(drag.last.x, pos.x) - stampOffset + brushSize - 1,
        Math.max(drag.last.y, pos.y) - stampOffset + brushSize - 1
      );
      drawnVersionRef.current = useCapeStore.getState().version;
      drag.last = pos;
    }
  };

  const handlePointerUp = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    if (drag.mode === 'draw') {
      useCapeStore.getState().commitEdit();
    } else if (drag.mode === 'rect') {
      const { fillRect, commitEdit } = useCapeStore.getState();
      const color = activeTool === 'rectangleEraser' ? null : useEditorStore.getState().drawingColor;
      fillRect(drag.start.x, drag.start.y, drag.end.x, drag.end.y, color);
      commitEdit();
      setRectPreview(null);
    }
  };

  const handleWheel = (e: React.WheelEvent) => {
    setUserZoom(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom * (e.deltaY > 0 ? 1 / 1.25 : 1.25))));
  };
  const zoomBy = (factor: number) => setUserZoom(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom * factor)));
  const fitView = () => {
    setUserZoom(null);
    setPan({ x: 0, y: 0 });
  };

  const hoveredRegion = hover ? regionAt(cape, hover.x, hover.y) : undefined;
  const brushOptions = [1, 2, 4, 8, 16, 32, 64, 128, 256].filter((n) => n <= cape.width / 4 || n === cape.scale);
  if (!brushOptions.includes(cape.scale)) brushOptions.push(cape.scale);
  brushOptions.sort((a, b) => a - b);

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-4 py-2">
        <div className="flex items-center gap-2">
          <span className="hidden text-sm font-medium sm:inline">マント</span>
          <span className="text-xs tabular-nums text-muted-foreground">
            {cape.width}×{cape.height}（{cape.scale}x）
          </span>
          {activeLayer && (
            <span className="max-w-40 truncate text-xs text-muted-foreground" title="描き込むレイヤー">
              {activeLayer.visible ? activeLayer.name : `${activeLayer.name}（非表示）`}
            </span>
          )}
          {hover && (
            <span className="rounded bg-muted px-1.5 py-0.5 text-xs tabular-nums">
              {hoveredRegion?.label ? `${hoveredRegion.label} ` : ''}({hover.x}, {hover.y})
            </span>
          )}
        </div>
        <TooltipProvider>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <ButtonGroup>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="outline" size="sm" onClick={() => zoomBy(1 / 1.5)} aria-label="縮小">
                    <ZoomOut className="h-3 w-3" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent><p>縮小</p></TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="outline" size="sm" onClick={() => zoomBy(1.5)} aria-label="拡大">
                    <ZoomIn className="h-3 w-3" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent><p>拡大</p></TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="outline" size="sm" onClick={fitView} aria-label="全体を表示">
                    <Maximize className="h-3 w-3" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent><p>全体を表示</p></TooltipContent>
              </Tooltip>
            </ButtonGroup>
            <Button variant={showRegions ? 'default' : 'outline'} size="sm" onClick={() => setShowRegions(!showRegions)}>
              <Grid3X3 className="mr-1 h-3 w-3" />
              パーツ枠
            </Button>
            <CanvasBackgroundMenu />
            <div className="flex items-center gap-1">
              <span className="text-xs text-muted-foreground">太さ</span>
              <Select value={String(brushSize)} onValueChange={(v) => setBrushSize(Number(v))}>
                <SelectTrigger className="h-8 w-[7.5rem] text-xs" aria-label="ブラシの太さ">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {brushOptions.map((n) => (
                    <SelectItem key={n} value={String(n)} className="text-xs">
                      {n}px{n === cape.scale ? '（1マス）' : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <span className="w-12 text-right text-xs tabular-nums text-muted-foreground">{Math.round(zoom * 100)}%</span>
          </div>
        </TooltipProvider>
      </div>

      {placing && <PlacingBar placing={placing} cape={cape} />}
      {pickLayer && (
        <div className="flex flex-wrap items-center gap-2 border-b border-border bg-amber-50 px-4 py-2 text-xs dark:bg-amber-950/40">
          <span>「{pickLayer.name}」の基本色を選択中：色の付いた部分をクリック</span>
          <Button size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={endColorPick}>
            キャンセル（Esc）
          </Button>
        </div>
      )}

      <div
        ref={containerRef}
        className="relative flex-1 touch-none select-none overflow-hidden"
        style={{ cursor: placing && !isPicking ? 'move' : activeTool === 'eyedropper' ? 'copy' : 'crosshair' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={() => setHover(null)}
        onWheel={handleWheel}
        onContextMenu={(e) => e.preventDefault()}
        data-testid="cape-canvas-area"
      >
        <canvas
          ref={textureRef}
          className="absolute shadow-sm"
          width={cape.width}
          height={cape.height}
          aria-label="マントのキャンバス"
          style={{
            left: origin.x,
            top: origin.y,
            width: cape.width * zoom,
            height: cape.height * zoom,
            imageRendering: 'pixelated',
            ...canvasBackgroundStyle(canvasBackground),
          }}
        />
        <canvas ref={overlayRef} className="pointer-events-none absolute inset-0 h-full w-full" />
        <ViewHint items={HINT_ITEMS} storageKey="skin-crafter:hint-cape" />
      </div>
    </div>
  );
}
