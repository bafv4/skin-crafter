// マントをプロジェクト（JSON）に入れる・取り出す
// k: 合成した PNG（レイヤーに対応する前の版でも開けるように残す）、kl: レイヤー（1 枚ずつ PNG）
import type { LayerType, MaterialType } from '../types/editor';
import { capeSize, clampCapeScale } from './cape';
import { capeFromBlob, capeToPngBlob } from './capeImage';
import {
  composeDocument,
  createCapeLayer,
  documentFromCape,
  isEmptyLayer,
  layerTexture,
  maxCapeLayers,
  type CapeDocument,
  type CapeLayer,
} from './capeLayers';

type CompactCapeLayer = {
  n: string;
  v: boolean;
  o: number;
  t: LayerType;
  b: [number, number, number, number];
  ns: [number, number, MaterialType | null, number | null];
  k: string | null; // 何も描かれていなければ null
};
export interface CapeProjectData {
  k?: string;
  kl?: { s: number; a: number; l: CompactCapeLayer[] };
}

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
const fromDataUrl = async (url: string) => capeFromBlob(await (await fetch(url)).blob());

// 何も描かれていなければ {}
export async function exportCapeProject(doc: CapeDocument): Promise<CapeProjectData> {
  if (doc.layers.every(isEmptyLayer)) return {};
  const l: CompactCapeLayer[] = [];
  for (const layer of doc.layers) {
    const { baseColor: b, noiseSettings: n } = layer;
    l.push({
      n: layer.name,
      v: layer.visible,
      o: layer.opacity,
      t: layer.layerType,
      b: [b.r, b.g, b.b, b.a],
      ns: [n.brightness, n.hue, n.material ?? null, n.grain ?? null],
      k: isEmptyLayer(layer) ? null : await toDataUrl(await capeToPngBlob(layerTexture(layer, doc.scale))),
    });
  }
  // レイヤーが 1 枚だけ（既定の状態）なら、合成した画像も同じなので作り直さない
  const [only] = doc.layers;
  const same = doc.layers.length === 1 && only.visible && only.opacity === 100 ? l[0].k : null;
  return {
    k: same ?? (await toDataUrl(await capeToPngBlob(composeDocument(doc)))),
    kl: { s: doc.scale, a: doc.layers.findIndex((layer) => layer.id === doc.activeLayerId), l },
  };
}

// マントが含まれていなければ null
export async function importCapeProject(data: CapeProjectData): Promise<CapeDocument | null> {
  if (data.kl) {
    const scale = clampCapeScale(data.kl.s);
    const { width } = capeSize(scale);
    const layers: CapeLayer[] = [];
    for (const l of data.kl.l.slice(0, maxCapeLayers(scale))) {
      const cape = l.k ? await fromDataUrl(l.k) : null;
      if (l.k && cape?.width !== width) continue;
      layers.push(
        createCapeLayer(scale, {
          name: l.n,
          visible: l.v,
          opacity: l.o,
          layerType: l.t,
          baseColor: { r: l.b[0], g: l.b[1], b: l.b[2], a: l.b[3] },
          noiseSettings: { brightness: l.ns[0], hue: l.ns[1], material: l.ns[2] ?? undefined, grain: l.ns[3] ?? undefined },
          data: cape?.data,
        })
      );
    }
    return { scale, layers, activeLayerId: layers[data.kl.a]?.id ?? null };
  }
  if (typeof data.k !== 'string') return null;
  const cape = await fromDataUrl(data.k);
  return cape ? documentFromCape(cape) : null;
}
