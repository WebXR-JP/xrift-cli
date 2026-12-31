import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { formatFileSize, resolveAvatarName, toVrmFileName, validateVrmFile } from '../file.js';

/** 先頭が JSON チャンクの GLB を作る */
function createGlb(json: string, { magic = 'glTF', version = 2, chunkType = 'JSON' } = {}): Buffer {
  const body = Buffer.from(json);
  const header = Buffer.alloc(20);
  header.write(magic, 0, 'ascii');
  header.writeUInt32LE(version, 4);
  header.writeUInt32LE(20 + body.length, 8);
  header.writeUInt32LE(body.length, 12);
  header.write(chunkType, 16, 'ascii');
  return Buffer.concat([header, body]);
}

const VRM1 = createGlb('{"extensionsUsed":["KHR_materials_unlit","VRMC_vrm"]}');

describe('avatar/file - validateVrmFile', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xrift-avatar-file-test-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function writeFile(name: string, data: Buffer): Promise<string> {
    const filePath = path.join(dir, name);
    await fs.writeFile(filePath, data);
    return filePath;
  }

  it('VRM 0.x と 1.0 を受け入れ、ファイルサイズを返す', async () => {
    const vrm0 = createGlb('{"extensionsUsed":["VRM"]}');
    await expect(validateVrmFile(await writeFile('a.vrm', vrm0))).resolves.toBe(vrm0.length);
    await expect(validateVrmFile(await writeFile('b.vrm', VRM1))).resolves.toBe(VRM1.length);
  });

  it.each(['a.vrm.glb', 'a.glb', 'A.VRM'])('拡張子 %s を受け入れる', async (name) => {
    await expect(validateVrmFile(await writeFile(name, VRM1))).resolves.toBe(VRM1.length);
  });

  it('対応していない拡張子はエラー', async () => {
    await expect(validateVrmFile(await writeFile('a.fbx', VRM1))).rejects.toThrow(
      'Unsupported file: a.fbx'
    );
  });

  it('存在しないファイルとフォルダーはエラー', async () => {
    await fs.mkdir(path.join(dir, 'folder.vrm'));
    await expect(validateVrmFile(path.join(dir, 'none.vrm'))).rejects.toThrow('File not found');
    await expect(validateVrmFile(path.join(dir, 'folder.vrm'))).rejects.toThrow('File not found');
  });

  it('500MB を超えるファイルはエラー', async () => {
    const filePath = await writeFile('big.vrm', VRM1);
    // 実際には書き込まず、サイズだけを大きくする
    await fs.truncate(filePath, 500 * 1024 * 1024 + 1);
    await expect(validateVrmFile(filePath)).rejects.toThrow('File is too large');
  });

  it.each(['{"extensionsUsed":["KHR_materials_unlit"]}', '{"asset":{"version":"2.0"}}'])(
    'VRM 拡張の無い GLB はエラー: %s',
    async (json) => {
      await expect(validateVrmFile(await writeFile('a.glb', createGlb(json)))).rejects.toThrow(
        'Not a VRM file'
      );
    }
  );

  it.each([
    ['空のファイル', Buffer.alloc(0)],
    ['GLB ではない', Buffer.from('this is not a glb file at all')],
    ['magic が違う', createGlb('{}', { magic: 'xxxx' })],
    ['version が違う', createGlb('{}', { version: 1 })],
    ['先頭が JSON チャンクではない', createGlb('{}', { chunkType: 'BIN\0' })],
    ['JSON が途中で切れている', VRM1.subarray(0, VRM1.length - 5)],
    ['JSON として読めない', createGlb('{"extensionsUsed":')],
  ])('壊れたファイルはエラー: %s', async (_label, data) => {
    await expect(validateVrmFile(await writeFile('a.vrm', data))).rejects.toThrow(
      'Not a valid GLB'
    );
  });
});

describe('avatar/file - resolveAvatarName', () => {
  it.each([
    ['/tmp/my-avatar.vrm', 'my-avatar'],
    ['/tmp/my-avatar.vrm.glb', 'my-avatar'],
    ['/tmp/my.avatar.GLB', 'my.avatar'],
  ])('%s から拡張子を除く', (filePath, expected) => {
    expect(resolveAvatarName(filePath)).toBe(expected);
  });

  it('--name を優先し、前後の空白を除く', () => {
    expect(resolveAvatarName('a.vrm', '  My Avatar ')).toBe('My Avatar');
  });

  it('濁点が分かれたファイル名を 1 文字にそろえる', () => {
    expect(resolveAvatarName('か\u3099.vrm')).toBe('が');
  });

  it('1〜50 文字でなければエラー', () => {
    expect(resolveAvatarName('a.vrm', 'あ'.repeat(50))).toHaveLength(50);
    expect(() => resolveAvatarName('a.vrm', 'あ'.repeat(51))).toThrow('1-50 characters (got 51)');
    expect(() => resolveAvatarName('a.vrm', '  ')).toThrow('1-50 characters (got 0)');
    expect(() => resolveAvatarName(`${'a'.repeat(51)}.vrm`)).toThrow('--name');
  });
});

describe('avatar/file - toVrmFileName / formatFileSize', () => {
  it.each(['/tmp/a.vrm', '/tmp/a.VRM', '/tmp/a.vrm.glb', '/tmp/a.glb'])(
    '%s を a.vrm にそろえる',
    (filePath) => {
      expect(toVrmFileName(filePath)).toBe('a.vrm');
    }
  );

  it('MB で表示する', () => {
    expect(formatFileSize(1.5 * 1024 * 1024)).toBe('1.5 MB');
  });
});
