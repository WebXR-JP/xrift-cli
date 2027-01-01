import path from 'node:path';
import fs from 'node:fs/promises';

const VRM_EXTENSION = /\.(vrm(\.glb)?|glb)$/i;
const MAX_FILE_SIZE = 500 * 1024 * 1024;
const MAX_NAME_LENGTH = 50;

const GLB_MAGIC = 0x46546c67; // "glTF"
const GLB_VERSION = 2;
const JSON_CHUNK_TYPE = 0x4e4f534a; // "JSON"
const GLB_HEADER_SIZE = 20; // ファイルヘッダー 12 + 先頭チャンクのヘッダー 8

/**
 * バイト数を MB 表記にする
 */
export function formatFileSize(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * アバター名を決める（--name、無ければ拡張子を除いたファイル名）
 */
export function resolveAvatarName(filePath: string, nameOption?: string): string {
  // macOS のファイル名は濁点が分かれた形のことがあるため、NFC にそろえる
  const name = (nameOption ?? path.basename(filePath).replace(VRM_EXTENSION, ''))
    .normalize('NFC')
    .trim();

  if (name.length < 1 || name.length > MAX_NAME_LENGTH) {
    throw new Error(
      `Avatar name must be 1-${MAX_NAME_LENGTH} characters (got ${name.length}). Use --name to set it.`
    );
  }

  return name;
}

/**
 * サーバーに送るファイル名を `.vrm` にそろえる
 */
export function toVrmFileName(filePath: string): string {
  return path.basename(filePath).replace(VRM_EXTENSION, '.vrm');
}

/**
 * VRM ファイルとして使えるかを検証し、ファイルサイズを返す
 */
export async function validateVrmFile(filePath: string): Promise<number> {
  const fileName = path.basename(filePath);

  if (!VRM_EXTENSION.test(fileName)) {
    throw new Error(`Unsupported file: ${fileName} (expected .vrm, .vrm.glb, or .glb)`);
  }

  const stat = await fs.stat(filePath).catch(() => null);
  if (!stat?.isFile()) {
    throw new Error(`File not found: ${filePath}`);
  }
  if (stat.size > MAX_FILE_SIZE) {
    throw new Error(
      `File is too large: ${formatFileSize(stat.size)} (max ${formatFileSize(MAX_FILE_SIZE)})`
    );
  }

  const gltf = await readGlbJson(filePath, stat.size);
  if (!gltf) {
    throw new Error(`Not a valid GLB (glTF 2.0) file: ${fileName}`);
  }

  const extensions = Array.isArray(gltf.extensionsUsed) ? gltf.extensionsUsed : [];
  if (!extensions.includes('VRM') && !extensions.includes('VRMC_vrm')) {
    throw new Error(`Not a VRM file: ${fileName} (no VRM extension found)`);
  }

  return stat.size;
}

/**
 * GLB の先頭にある JSON チャンクだけを読む。GLB として壊れていれば null
 */
async function readGlbJson(
  filePath: string,
  fileSize: number
): Promise<{ extensionsUsed?: unknown } | null> {
  if (fileSize < GLB_HEADER_SIZE) return null;

  const handle = await fs.open(filePath, 'r');
  try {
    const header = Buffer.alloc(GLB_HEADER_SIZE);
    await handle.read(header, 0, GLB_HEADER_SIZE, 0);

    const jsonLength = header.readUInt32LE(12);
    if (
      header.readUInt32LE(0) !== GLB_MAGIC ||
      header.readUInt32LE(4) !== GLB_VERSION ||
      header.readUInt32LE(16) !== JSON_CHUNK_TYPE ||
      GLB_HEADER_SIZE + jsonLength > fileSize
    ) {
      return null;
    }

    const json = Buffer.alloc(jsonLength);
    await handle.read(json, 0, jsonLength, GLB_HEADER_SIZE);
    return JSON.parse(json.toString('utf-8'));
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  } finally {
    await handle.close();
  }
}
