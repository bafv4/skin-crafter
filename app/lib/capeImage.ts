// マントと画像ファイルの変換（ブラウザの canvas を使う）
import { canvasToBlob } from './skinRenderer';
import { capeFromPixels, type CapeTexture, type Placement } from './cape';

export function capeToCanvas(cape: CapeTexture): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = cape.width;
  canvas.height = cape.height;
  const ctx = canvas.getContext('2d')!;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(cape.data), cape.width, cape.height), 0, 0);
  return canvas;
}

export function capeToPngBlob(cape: CapeTexture): Promise<Blob> {
  return canvasToBlob(capeToCanvas(cape));
}

// 画像ファイル（PNG・JPEG・GIF・WebP など）を読み込む
export async function loadImageFromBlob(blob: Blob): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(blob);
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function imageSize(image: ImageBitmap | HTMLImageElement | HTMLCanvasElement): { width: number; height: number } {
  return 'naturalWidth' in image
    ? { width: image.naturalWidth, height: image.naturalHeight }
    : { width: image.width, height: image.height };
}

function imagePixels(image: CanvasImageSource, width: number, height: number): Uint8ClampedArray {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(image, 0, 0);
  return ctx.getImageData(0, 0, width, height).data;
}

// マント画像として読み込む（64n×32n または 22n×17n の画像のみ。それ以外は null）
export async function capeFromBlob(blob: Blob): Promise<CapeTexture | null> {
  const image = await loadImageFromBlob(blob);
  const { width, height } = imageSize(image);
  return capeFromPixels(width, height, imagePixels(image, width, height));
}

// 画像を placement の位置・大きさで、マントと同じ大きさの RGBA 配列に描く
// smooth: true ならなめらかに、false ならドットのまま（最近傍）拡大縮小する
export function rasterizePlacement(
  image: CanvasImageSource,
  placement: Placement,
  cape: Pick<CapeTexture, 'width' | 'height'>,
  smooth: boolean
): Uint8ClampedArray {
  const canvas = document.createElement('canvas');
  canvas.width = cape.width;
  canvas.height = cape.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = smooth;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, placement.x, placement.y, placement.width, placement.height);
  return ctx.getImageData(0, 0, cape.width, cape.height).data;
}

