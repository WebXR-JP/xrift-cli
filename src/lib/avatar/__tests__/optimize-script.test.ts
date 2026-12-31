import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/**
 * avatar-tools/optimize.mjs のテスト
 *
 * 最適化のライブラリは CLI の依存に無いため、画像を読むところだけをまねた代わりを置いて、
 * 実際と同じように別プロセスで動かす。
 */
const SCRIPT = path.resolve('avatar-tools/optimize.mjs');

const STUBS = {
  // loadVRM は本物と同じく、画像を読めなくてもログを出すだけで成功を返す
  '@webxr-jp/avatar-optimizer/index.js': `
    const ok = (value) => ({ isErr: () => false, value });
    export async function loadVRM(buffer) {
      const file = Buffer.from(buffer);
      const jsonEnd = 20 + file.readUInt32LE(12);
      const { bufferViews } = JSON.parse(file.toString('utf-8', 20, jsonEnd));
      for (const { byteOffset, byteLength } of bufferViews) {
        const start = jsonEnd + 8 + byteOffset;
        await createImageBitmap(new Blob([file.subarray(start, start + byteLength)])).catch(
          (error) => console.error(error.message)
        );
      }
      return ok({ scene: { updateMatrixWorld() {} } });
    }
    export const optimizeModel = async () => ok();
    export const exportVRM = async () => ok(new TextEncoder().encode('optimized').buffer);
  `,
  '@webxr-jp/avatar-optimizer/node.js': `
    export function installNodePolyfills() {
      globalThis.createImageBitmap = async (blob) => {
        const text = await blob.text();
        if (!text.includes('PNG') || text.includes('broken')) throw new Error('Crc error');
      };
    }
    export const createNodeAtlasRenderer = async () => ({
      isErr: () => false,
      value: { dispose() {} },
    });
  `,
  '@webxr-jp/avatar-optimizer/package.json': JSON.stringify({
    type: 'module',
    exports: { '.': './index.js', './node': './node.js' },
  }),
  'webgpu/index.js': `
    export const globals = {};
    export const create = () => console.log('GPU created');
  `,
  'webgpu/package.json': JSON.stringify({ type: 'module', exports: './index.js' }),
};

const PNG = Buffer.from('\x89PNG\r\n\x1a\n', 'latin1');
const BROKEN_PNG = Buffer.concat([PNG, Buffer.from('broken')]);
const JPEG = Buffer.from('\xff\xd8\xff PNG', 'latin1'); // 代わりの読み込み器は PNG の文字だけを見る
const KTX2 = Buffer.from('\xabKTX 20\xbb\r\n\x1a\n', 'latin1');
const WEBP = Buffer.from('RIFF\x24\0\0\0WEBPVP8 ', 'latin1');
const AVIF = Buffer.from('\0\0\0\x1cftypavif', 'latin1');

/** 画像と JSON から GLB を作る */
function createGlb(images: Buffer[], json: Record<string, unknown>): Buffer {
  let byteOffset = 0;
  const bufferViews = images.map(({ byteLength }) => {
    const view = { buffer: 0, byteOffset, byteLength };
    byteOffset += byteLength;
    return view;
  });
  const imageDefs = images.map((_, index) => ({ bufferView: index, name: `picture-${index}` }));
  const text = Buffer.from(JSON.stringify({ images: imageDefs, bufferViews, ...json }));

  const header = Buffer.alloc(20);
  header.write('glTF', 0, 'ascii');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + text.length + 8 + byteOffset, 8);
  header.writeUInt32LE(text.length, 12);
  header.write('JSON', 16, 'ascii');
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(byteOffset, 0);
  binHeader.write('BIN\0', 4, 'ascii');
  return Buffer.concat([header, text, binHeader, ...images]);
}

/** 0 番のテクスチャだけを使う材質 */
const MATERIALS = [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }];

describe('avatar-tools/optimize.mjs', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xrift-optimize-script-test-'));
    await fs.copyFile(SCRIPT, path.join(dir, 'optimize.mjs'));
    for (const [name, content] of Object.entries(STUBS)) {
      const target = path.join(dir, 'node_modules', name);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, content);
    }
  });

  afterAll(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  /** 最適化を動かし、終わり方と出力を返す */
  async function run(file: Buffer) {
    const input = path.join(dir, 'in.vrm');
    const output = path.join(dir, 'out.vrm');
    await fs.writeFile(input, file);
    await fs.rm(output, { force: true });
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [path.join(dir, 'optimize.mjs'), input, output],
      { encoding: 'utf-8' }
    );
    const result = await fs.readFile(output, 'utf-8').catch(() => null);
    return { status, stdout, stderr, result };
  }

  const SUCCESS = { status: 0, stderr: '', result: 'optimized' };

  it.each([
    ['PNG', PNG],
    ['JPEG', JPEG],
  ])('%s の画像は最適化する', async (_format, image) => {
    const file = createGlb([image], { materials: MATERIALS, textures: [{ source: 0 }] });
    expect(await run(file)).toMatchObject(SUCCESS);
  });

  it.each([
    ['KTX2', KTX2, { extensions: { KHR_texture_basisu: { source: 0 } } }],
    ['KTX2', KTX2, { source: 0, extensions: { KHR_texture_basisu: { source: 0 } } }],
    ['WebP', WEBP, { extensions: { EXT_texture_webp: { source: 0 } } }],
    ['WebP', WEBP, { source: 0 }],
    ['AVIF', AVIF, { extensions: { EXT_texture_avif: { source: 0 } } }],
    ['unsupported or broken', Buffer.from('BM bitmap'), { source: 0 }],
  ])('%s の画像があれば、GPU を用意する前に止める', async (format, image, texture) => {
    const file = createGlb([image], { materials: MATERIALS, textures: [texture] });

    const { status, stdout, stderr, result } = await run(file);

    expect(status).toBe(1);
    expect(stderr).toBe(
      `The VRM contains ${format} images, which this command cannot read (only PNG and JPEG are supported). ` +
        'If the VRM is already optimized, use the original file, or upload it from the browser.\n'
    );
    expect(stdout).not.toContain('GPU created');
    expect(result).toBeNull();
  });

  it('PNG の代わりがある KTX2 では止めない', async () => {
    const texture = { source: 0, extensions: { KHR_texture_basisu: { source: 1 } } };
    const file = createGlb([PNG, KTX2], { materials: MATERIALS, textures: [texture] });
    expect(await run(file)).toMatchObject(SUCCESS);
  });

  it.each([
    ['WebP', WEBP],
    ['壊れた PNG', BROKEN_PNG],
  ])('%s がサムネイルにだけ使われていれば止めない', async (_label, thumbnail) => {
    const vrm1 = createGlb([PNG, thumbnail], {
      materials: MATERIALS,
      textures: [{ source: 0 }],
      extensions: { VRMC_vrm: { meta: { thumbnailImage: 1 } } },
    });
    expect(await run(vrm1)).toMatchObject(SUCCESS);

    // VRM 0.x のサムネイルは textures を通して指す
    const vrm0 = createGlb([PNG, thumbnail], {
      materials: MATERIALS,
      textures: [{ source: 0 }, { source: 1 }],
      extensions: {
        VRM: { meta: { texture: 1 }, materialProperties: [{ textureProperties: { _MainTex: 0 } }] },
      },
    });
    expect(await run(vrm0)).toMatchObject(SUCCESS);
  });

  it('VRM 0.x の材質だけが使う画像も確かめる', async () => {
    const file = createGlb([PNG, WEBP], {
      materials: MATERIALS,
      textures: [{ source: 0 }, { source: 1 }],
      extensions: { VRM: { materialProperties: [{ textureProperties: { _SphereAdd: 1 } }] } },
    });
    expect((await run(file)).stderr).toContain('The VRM contains WebP images');
  });

  it('PNG が壊れていて読めなければ、画像の名前と理由を出して止める', async () => {
    const file = createGlb([BROKEN_PNG], { materials: MATERIALS, textures: [{ source: 0 }] });

    const { status, stderr, result } = await run(file);

    expect(status).toBe(1);
    expect(stderr).toBe(
      'The VRM contains an image that this command could not read: picture-0 (Crc error). ' +
        'Export the VRM again, or upload it from the browser.\n'
    );
    expect(result).toBeNull();
  });

  it.each([
    ['空のファイル', Buffer.alloc(0)],
    ['JSON が途中で切れている', createGlb([], {}).subarray(0, 30)],
  ])('GLB として読めなければ、そのことを出す: %s', async (_label, file) => {
    expect(await run(file)).toMatchObject({
      status: 1,
      stderr: 'Not a valid GLB (glTF 2.0) file\n',
    });
  });
});
