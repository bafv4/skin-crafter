// レイヤーのノイズ（スキン・マント共通）: 基本色から、素材ごとのくせをつけて 1 ピクセル分の色を作る
import type { MaterialType, RGBA } from '../types/editor';

// Noise direction type
export type NoiseDirection = 'both' | 'positive' | 'negative';

// Apply brightness noise to a color
function applyBrightnessNoise(color: RGBA, intensity: number, direction: NoiseDirection = 'both'): RGBA {
  let variation: number;
  if (direction === 'positive') {
    variation = Math.random() * intensity * 2.55;
  } else if (direction === 'negative') {
    variation = -Math.random() * intensity * 2.55;
  } else {
    variation = ((Math.random() - 0.5) * 2 * intensity * 2.55);
  }
  return {
    r: Math.max(0, Math.min(255, Math.round(color.r + variation))),
    g: Math.max(0, Math.min(255, Math.round(color.g + variation))),
    b: Math.max(0, Math.min(255, Math.round(color.b + variation))),
    a: color.a,
  };
}

// Apply hue shift to a color
function applyHueShift(color: RGBA, intensity: number, direction: NoiseDirection = 'both'): RGBA {
  const r = color.r / 255;
  const g = color.g / 255;
  const b = color.b / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;

  if (max === min) {
    return color;
  }

  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);

  let h = 0;
  if (max === r) {
    h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  } else if (max === g) {
    h = ((b - r) / d + 2) / 6;
  } else {
    h = ((r - g) / d + 4) / 6;
  }

  let shift: number;
  if (direction === 'positive') {
    shift = Math.random() * (intensity / 100) * 0.1;
  } else if (direction === 'negative') {
    shift = -Math.random() * (intensity / 100) * 0.1;
  } else {
    shift = (Math.random() - 0.5) * 2 * (intensity / 100) * 0.1;
  }
  h = (h + shift + 1) % 1;

  const hue2rgb = (p: number, q: number, t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };

  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;

  return {
    r: Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    g: Math.round(hue2rgb(p, q, h) * 255),
    b: Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
    a: color.a,
  };
}

// Apply saturation shift
function applySaturationShift(color: RGBA, intensity: number, direction: NoiseDirection = 'both'): RGBA {
  const r = color.r / 255;
  const g = color.g / 255;
  const b = color.b / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;

  if (max === min) return color;

  const d = max - min;
  let s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) {
    h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  } else if (max === g) {
    h = ((b - r) / d + 2) / 6;
  } else {
    h = ((r - g) / d + 4) / 6;
  }

  let shift: number;
  if (direction === 'positive') {
    shift = Math.random() * (intensity / 100) * 0.3;
  } else if (direction === 'negative') {
    shift = -Math.random() * (intensity / 100) * 0.3;
  } else {
    shift = (Math.random() - 0.5) * 2 * (intensity / 100) * 0.3;
  }
  s = Math.max(0, Math.min(1, s + shift));

  const hue2rgb = (p: number, q: number, t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };

  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;

  return {
    r: Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    g: Math.round(hue2rgb(p, q, h) * 255),
    b: Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
    a: color.a,
  };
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
