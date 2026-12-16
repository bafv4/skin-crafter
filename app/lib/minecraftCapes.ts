// Minecraft（Java 版）がキャッシュしたマント画像を探し、差し替える
//
// ゲームはダウンロードしたスキン・マントの画像を .minecraft/assets の下に、テクスチャのハッシュを
// ファイル名（拡張子なし）にして保存する。フォルダ名はバージョンや情報源で表記が分かれる
// （assets/skins/<先頭2文字>/ など）ため、フォルダ名には頼らず「ハッシュ名の PNG で、横縦比が 2:1」
// のファイルをマントとみなして探す。
//
// 書き込み（上書き）は、ユーザーが選んだフォルダに書ける File System Access API
// （showDirectoryPicker）が使えるブラウザ（Chrome / Edge）だけで行う。
// Firefox / Safari はフォルダの読み取り（<input webkitdirectory>）だけができる。
import { detectCapeScale, readPngSize } from './cape';

// テクスチャのハッシュ（16 進数 40〜64 桁）だけのファイル名
const HASH_FILE_NAME = /^[0-9a-f]{40,64}$/i;
// assets の下で、スキン・マント以外の大量のファイルがあるフォルダ（探さない）
const SKIP_DIRS = new Set(['objects', 'indexes', 'log_configs', 'virtual', 'saves', 'versions', 'libraries', 'logs']);
// 探すフォルダの深さの上限（.minecraft/assets/skins/xx/<hash> まで届けば十分）
const MAX_DEPTH = 5;

export interface FoundCape {
  name: string; // ファイル名（ハッシュ）
  path: string; // 選んだフォルダからの相対パス（表示用）
  width: number;
  height: number;
  scale: number;
  lastModified: number;
  file: File;
  // Chrome / Edge で選んだ場合だけ。上書きに使う
  handle?: FileSystemFileHandle;
  dirHandle?: FileSystemDirectoryHandle;
}

export function supportsDirectoryWrite(): boolean {
  return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
}

// パス（/ 区切り）がマントの候補を探す対象か
export function isCandidatePath(path: string): boolean {
  const parts = path.split('/').filter(Boolean);
  const name = parts[parts.length - 1] ?? '';
  if (!HASH_FILE_NAME.test(name)) return false;
  // .minecraft や assets を選んだときに、探さないフォルダの中のファイルは除く
  return !parts.slice(0, -1).some((dir) => SKIP_DIRS.has(dir));
}

// ファイルがマント画像（横縦比 2:1 の PNG）なら情報を返す
export async function inspectCapeFile(file: File, path: string): Promise<FoundCape | null> {
  const head = new Uint8Array(await file.slice(0, 24).arrayBuffer());
  const size = readPngSize(head);
  if (!size) return null;
  const detected = detectCapeScale(size.width, size.height);
  if (!detected || detected.legacy) return null;
  return {
    name: file.name,
    path,
    width: size.width,
    height: size.height,
    scale: detected.scale,
    lastModified: file.lastModified,
    file,
  };
}

function newestFirst(a: FoundCape, b: FoundCape) {
  return b.lastModified - a.lastModified;
}

// <input type="file" webkitdirectory> で選んだファイルから探す（全ブラウザ）
export async function findCapesInFileList(files: Iterable<File>): Promise<FoundCape[]> {
  const found: FoundCape[] = [];
  for (const file of files) {
    const path = file.webkitRelativePath || file.name;
    if (!isCandidatePath(path)) continue;
    const cape = await inspectCapeFile(file, path);
    if (cape) found.push(cape);
  }
  return found.sort(newestFirst);
}

// showDirectoryPicker で選んだフォルダから探す（Chrome / Edge。上書きできる）
export async function findCapesInDirectory(root: FileSystemDirectoryHandle): Promise<FoundCape[]> {
  const found: FoundCape[] = [];
  const walk = async (dir: FileSystemDirectoryHandle, path: string, depth: number) => {
    // ディレクトリをそのまま回すと [名前, ハンドル] の組になるので、values() でハンドルだけを取る
    const entries = (dir as unknown as { values(): AsyncIterable<FileSystemHandle> }).values();
    for await (const entry of entries) {
      const entryPath = path ? `${path}/${entry.name}` : entry.name;
      if (entry.kind === 'directory') {
        if (depth < MAX_DEPTH && !SKIP_DIRS.has(entry.name)) {
          await walk(entry as FileSystemDirectoryHandle, entryPath, depth + 1);
        }
      } else if (isCandidatePath(entryPath)) {
        const handle = entry as FileSystemFileHandle;
        const cape = await inspectCapeFile(await handle.getFile(), entryPath);
        if (cape) found.push({ ...cape, handle, dirHandle: dir });
      }
    }
  };
  await walk(root, '', 0);
  return found.sort(newestFirst);
}

export function backupName(name: string): string {
  return `${name}.bak`;
}

async function writeFile(handle: FileSystemFileHandle, data: Blob) {
  const writable = await handle.createWritable();
  await writable.write(data);
  await writable.close();
}

async function getBackup(cape: FoundCape): Promise<FileSystemFileHandle | null> {
  try {
    return await cape.dirHandle!.getFileHandle(backupName(cape.name));
  } catch {
    return null;
  }
}

export async function hasBackup(cape: FoundCape): Promise<boolean> {
  return !!cape.dirHandle && (await getBackup(cape)) !== null;
}

// マントを上書きする。初めて上書きするときは元のファイルを「<ハッシュ>.bak」として残す
export async function overwriteCape(cape: FoundCape, png: Blob): Promise<{ backupCreated: boolean }> {
  if (!cape.handle || !cape.dirHandle) throw new Error('このブラウザではフォルダに書き込めません');
  let backupCreated = false;
  if (!(await getBackup(cape))) {
    const original = await cape.handle.getFile();
    const backup = await cape.dirHandle.getFileHandle(backupName(cape.name), { create: true });
    await writeFile(backup, original);
    backupCreated = true;
  }
  await writeFile(cape.handle, png);
  return { backupCreated };
}

// バックアップ（.bak）から元のマントに戻す
export async function restoreCape(cape: FoundCape): Promise<boolean> {
  if (!cape.handle || !cape.dirHandle) return false;
  const backup = await getBackup(cape);
  if (!backup) return false;
  await writeFile(cape.handle, await backup.getFile());
  return true;
}
