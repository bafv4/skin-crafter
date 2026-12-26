// レイヤーのノイズ（スキン・マント共通）: 基本色から、素材ごとのくせをつけて 1 ピクセル分の色を作る
import type { MaterialType, RGBA } from '../types/editor';
import { hslToRgb, rgbToHsl } from './noiseGenerator';

// Noise direction type
type NoiseDirection = 'both' | 'positive' | 'negative';

// max までの乱数。向きに応じて 0〜max、-max〜0、-max〜max
function randomIn(direction: NoiseDirection, max: number): number {
  if (direction === 'positive') return Math.random() * max;
  if (direction === 'negative') return -Math.random() * max;
  return (Math.random() - 0.5) * 2 * max;
}

function applyBrightnessNoise(color: RGBA, intensity: number, direction: NoiseDirection): RGBA {
  const variation = randomIn(direction, intensity * 2.55);
  const shift = (v: number) => Math.max(0, Math.min(255, Math.round(v + variation)));
  return { r: shift(color.r), g: shift(color.g), b: shift(color.b), a: color.a };
}

// 色相・彩度を変える。灰色（彩度 0）には色味を付けない
function applyHueShift(color: RGBA, intensity: number, direction: NoiseDirection): RGBA {
  const [h, s, l] = rgbToHsl(color.r, color.g, color.b);
  if (s === 0) return color;
  const [r, g, b] = hslToRgb((h + randomIn(direction, (intensity / 100) * 0.1) + 1) % 1, s, l);
  return { r, g, b, a: color.a };
}

function applySaturationShift(color: RGBA, intensity: number, direction: NoiseDirection): RGBA {
  const [h, s, l] = rgbToHsl(color.r, color.g, color.b);
  if (s === 0) return color;
  const shifted = Math.max(0, Math.min(1, s + randomIn(direction, (intensity / 100) * 0.3)));
  const [r, g, b] = hslToRgb(h, shifted, l);
  return { r, g, b, a: color.a };
}

// Material-specific noise application
export function applyMaterialNoise(
  color: RGBA,
  brightness: number,
  hue: number,
  brightnessDir: NoiseDirection,
  hueDir: NoiseDirection,
  material: MaterialType
): RGBA {
  let result = { ...color };

  switch (material) {
    case 'hair': {
      if (brightness > 0) {
        const darkBias = Math.random() < 0.7 ? 'negative' : 'positive';
        result = applyBrightnessNoise(result, brightness * 1.2, darkBias);
      }
      if (hue > 0) {
        result = applyHueShift(result, hue * 0.5, 'positive');
      }
      break;
    }

    case 'cloth': {
      if (brightness > 0) {
        result = applyBrightnessNoise(result, brightness * 0.8, brightnessDir);
      }
      if (hue > 0) {
        result = applySaturationShift(result, hue * 0.6, 'negative');
        result = applyHueShift(result, hue * 0.3, hueDir);
      }
      break;
    }

    case 'skin': {
      if (brightness > 0) {
        result = applyBrightnessNoise(result, brightness * 0.6, brightnessDir);
      }
      if (hue > 0) {
        result = applyHueShift(result, hue * 0.7, 'positive');
        result = applySaturationShift(result, hue * 0.3, 'both');
      }
      break;
    }

    case 'metal': {
      if (brightness > 0) {
        const isHighlight = Math.random() < 0.3;
        if (isHighlight) {
          result = applyBrightnessNoise(result, brightness * 2.0, 'positive');
        } else {
          result = applyBrightnessNoise(result, brightness * 0.8, 'negative');
        }
      }
      if (hue > 0) {
        result = applySaturationShift(result, hue * 0.4, 'negative');
      }
      break;
    }

    case 'plastic': {
      if (brightness > 0) {
        result = applyBrightnessNoise(result, brightness * 0.5, brightnessDir);
      }
      if (hue > 0) {
        result = applyHueShift(result, hue * 0.4, hueDir);
      }
      break;
    }

    case 'other':
    default: {
      if (brightness > 0) {
        result = applyBrightnessNoise(result, brightness, brightnessDir);
      }
      if (hue > 0) {
        result = applyHueShift(result, hue, hueDir);
      }
      break;
    }
  }

  return result;
}
