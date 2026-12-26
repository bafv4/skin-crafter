// レイヤー設定ダイアログ（スキン・マント共通）: 名前・種類・基本色・不透明度・ノイズ
import { useEffect, useState } from 'react';
import { Pipette, Trash2, Wand2, RefreshCw, Palette, PaintBucket } from 'lucide-react';
import { Button } from '@components/ui/button';
import { Input } from '@components/ui/input';
import { Label } from '@components/ui/label';
import { Slider } from '@components/ui/slider';
import { ColorPicker } from '@components/ui/color-picker';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@components/ui/select';
import type { LayerType, MaterialType, NoiseSettings, RGBA } from '../../types/editor';

// Material options for noise generation
const MATERIAL_OPTIONS: { value: MaterialType; label: string; description: string }[] = [
  { value: 'other', label: 'その他', description: '標準的なノイズパターン' },
  { value: 'hair', label: '髪', description: '髪の毛のような暗いストリークと暖色系' },
  { value: 'cloth', label: '布', description: '布地のような微細なフェード効果' },
  { value: 'skin', label: '肌', description: '暖色系の柔らかいバリエーション' },
  { value: 'metal', label: '金属', description: 'ハイライトを含む高コントラスト' },
  { value: 'plastic', label: 'プラスチック', description: '滑らかで均一な光沢のある表面' },
];

// Logarithmic scale conversion for sliders
// Converts linear slider value (0-100) to logarithmic actual value (0-20)
function linearToLog(linearValue: number): number {
  if (linearValue === 0) return 0;
  const sign = linearValue >= 0 ? 1 : -1;
  const absValue = Math.abs(linearValue);
  // Use log scale: maps 0->0, 50->~2, 100->20
  const logValue = (Math.pow(10, absValue / 50) - 1) * (20 / 99);
  return sign * logValue;
}

// Converts logarithmic actual value back to linear slider value
function logToLinear(logValue: number): number {
  if (logValue === 0) return 0;
  const sign = logValue >= 0 ? 1 : -1;
  const absValue = Math.abs(logValue);
  // Inverse: maps 0->0, 20->100
  const linearValue = 50 * Math.log10(absValue * 99 / 20 + 1);
  return Math.round(sign * Math.min(100, linearValue));
}

// Format value with 2 significant figures
function formatPercent(val: number): string {
  if (val === 0) return '0%';
  const sign = val >= 0 ? '+' : '';
  const absVal = Math.abs(val);
  // Use toPrecision for 2 significant figures, then convert back to number to remove trailing zeros
  const formatted = Number(absVal.toPrecision(2));
  return `${sign}${val >= 0 ? formatted : -formatted}%`;
}

export interface LayerSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  layer: {
    id: string;
    name: string;
    layerType: LayerType;
    baseColor: RGBA;
    opacity: number;
    noiseSettings: NoiseSettings;
  } | null;
  // キャンバスから基本色を取得している間はダイアログを一時的に隠す
  // （コンポーネントはマウントしたままにし、未適用のノイズ設定などを保持する）
  isPickingColor: boolean;
  onRename: (name: string) => void;
  onTypeChange: (type: LayerType) => void;
  // 操作中は onColorChange / onOpacityChange、操作の終わりに onColorCommit / onOpacityCommit を呼ぶ
  onColorChange: (color: RGBA) => void;
  onColorCommit: () => void;
  onPickColor: () => void;
  onOpacityChange: (opacity: number) => void;
  onOpacityCommit?: () => void;
  // brightness / hue の符号は向き
  onApplyNoise: (noise: { brightness: number; hue: number; material: MaterialType }) => void;
  onResetNoise: () => void;
  // ノイズの追加の設定（マントの粒の大きさなど）
  noiseOptions?: React.ReactNode;
}

export function LayerSettingsDialog({
  open,
  onOpenChange,
  layer,
  isPickingColor,
  onRename,
  onTypeChange,
  onColorChange,
  onColorCommit,
  onPickColor,
  onOpacityChange,
  onOpacityCommit,
  onApplyNoise,
  onResetNoise,
  noiseOptions,
}: LayerSettingsDialogProps) {
  // Layer name editing
  const [editName, setEditName] = useState(layer?.name ?? '');

  // Noise settings - store as linear slider values internally
  const [brightnessSlider, setBrightnessSlider] = useState(0);
  const [hueSlider, setHueSlider] = useState(0);
  const [material, setMaterial] = useState<MaterialType>('other');

  // Reset states when dialog opens with new layer
  useEffect(() => {
    if (open && layer) {
      setEditName(layer.name);
    }
  }, [open, layer?.id]);

  // ノイズのスライダーは、開いたときと適用済みの設定が変わったとき（元に戻すなど）に合わせる
  const appliedBrightness = layer?.noiseSettings.brightness ?? 0;
  const appliedHue = layer?.noiseSettings.hue ?? 0;
  const appliedMaterial = layer?.noiseSettings.material ?? 'other';
  useEffect(() => {
    if (open) {
      // Convert stored log values back to linear slider positions
      setBrightnessSlider(logToLinear(appliedBrightness));
      setHueSlider(logToLinear(appliedHue));
      setMaterial(appliedMaterial);
    }
  }, [open, layer?.id, appliedBrightness, appliedHue, appliedMaterial]);

  if (!layer) return null;

  // Get actual logarithmic values for display and application
  const brightness = linearToLog(brightnessSlider);
  const hue = linearToLog(hueSlider);

  const handleResetNoise = () => {
    onResetNoise();
    setBrightnessSlider(0);
    setHueSlider(0);
  };

  const handleNameChange = () => {
    if (editName.trim() && editName !== layer.name) {
      onRename(editName.trim());
    }
  };

  const selectedMaterial = MATERIAL_OPTIONS.find((m) => m.value === material);

  const isDirectMode = layer.layerType === 'direct';

  // Check if noise has been applied (to show reset button)
  const hasNoise = layer.noiseSettings.brightness !== 0 || layer.noiseSettings.hue !== 0;

  const handleSave = () => {
    handleNameChange();
    onOpenChange(false);
  };

  return (
    <Dialog open={open && !isPickingColor} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[500px] max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>レイヤー設定</DialogTitle>
        </DialogHeader>

        <div className="flex flex-col gap-6 py-4 flex-1 overflow-y-auto">
          {/* Layer Name */}
          <div className="flex flex-col gap-2">
            <Label>レイヤー名</Label>
            <Input
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              onBlur={handleNameChange}
              onKeyDown={(e) => e.key === 'Enter' && handleNameChange()}
            />
          </div>

          {/* Layer Type */}
          <div className="flex flex-col gap-2">
            <Label>レイヤータイプ</Label>
            <div className="flex gap-2">
              <Button
                variant={layer.layerType === 'singleColor' ? 'default' : 'outline'}
                className="flex-1 gap-2"
                onClick={() => onTypeChange('singleColor')}
              >
                <PaintBucket className="h-4 w-4" />
                単色モード
              </Button>
              <Button
                variant={layer.layerType === 'direct' ? 'default' : 'outline'}
                className="flex-1 gap-2"
                onClick={() => onTypeChange('direct')}
              >
                <Palette className="h-4 w-4" />
                マルチカラー
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {layer.layerType === 'singleColor'
                ? '描画時にレイヤーの基本色が使用されます'
                : '描画時にツールバーの描画カラーが使用されます'}
            </p>
          </div>

          {/* Base Color (only for singleColor mode) */}
          {layer.layerType === 'singleColor' && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <Label>基本色</Label>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1.5"
                  onClick={() => {
                    handleNameChange();
                    onPickColor();
                  }}
                >
                  <Pipette className="h-3.5 w-3.5" />
                  キャンバスから取得
                </Button>
              </div>
              <div className="p-3 border rounded-lg">
                <ColorPicker
                  color={layer.baseColor}
                  onChange={onColorChange}
                  onChangeComplete={onColorCommit}
                />
              </div>
            </div>
          )}

          {/* Opacity */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <Label>不透明度</Label>
              <span className="text-sm text-muted-foreground">{layer.opacity ?? 100}%</span>
            </div>
            <Slider
              value={[layer.opacity ?? 100]}
              onValueChange={([v]) => onOpacityChange(v)}
              onValueCommit={onOpacityCommit}
              min={0}
              max={100}
              step={1}
            />
          </div>

          {/* Noise Section */}
          <div className={`flex flex-col gap-3 border-t pt-4 ${isDirectMode ? 'opacity-50' : ''}`}>
            <div className="flex items-center justify-between">
              <Label className="text-base font-semibold flex items-center gap-2">
                <Wand2 className="h-4 w-4" />
                ノイズ
              </Label>
              <div className="flex gap-2">
                {hasNoise && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleResetNoise}
                    disabled={isDirectMode}
                  >
                    <Trash2 className="h-3.5 w-3.5 mr-1" />
                    リセット
                  </Button>
                )}
                <Button
                  size="sm"
                  onClick={() => onApplyNoise({ brightness, hue, material })}
                  disabled={isDirectMode || (brightness === 0 && hue === 0)}
                >
                  <RefreshCw className="h-3.5 w-3.5 mr-1" />
                  生成
                </Button>
              </div>
            </div>

            {isDirectMode && (
              <p className="text-xs text-muted-foreground">
                マルチカラーモードではノイズを適用できません
              </p>
            )}

            <div className="flex flex-col gap-2">
              <Label className="text-sm">マテリアル</Label>
              <Select value={material} onValueChange={(v) => setMaterial(v as MaterialType)} disabled={isDirectMode}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MATERIAL_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {selectedMaterial && !isDirectMode && (
                <p className="text-xs text-muted-foreground">{selectedMaterial.description}</p>
              )}
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <Label className="text-sm">明るさ</Label>
                <span className="text-sm text-muted-foreground">{formatPercent(brightness)}</span>
              </div>
              <Slider
                value={[brightnessSlider]}
                onValueChange={([v]) => setBrightnessSlider(v)}
                min={-100}
                max={100}
                step={1}
                disabled={isDirectMode}
              />
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <Label className="text-sm">色相シフト</Label>
                <span className="text-sm text-muted-foreground">{formatPercent(hue)}</span>
              </div>
              <Slider
                value={[hueSlider]}
                onValueChange={([v]) => setHueSlider(v)}
                min={-100}
                max={100}
                step={1}
                disabled={isDirectMode}
              />
            </div>
            {noiseOptions}
          </div>
        </div>

        <DialogFooter className="border-t pt-4 mt-auto shrink-0">
          <Button onClick={handleSave}>
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
