/**
 * VRM を XRift 向けに最適化する（xrift upload avatar から別プロセスで呼ばれる）
 *
 * 使い方: node optimize.mjs <input> <output>
 * ログは stdout、失敗の理由だけを stderr に出し、失敗したら終了コード 1 で終わる。
 */
import fs from 'node:fs';
import { Buffer } from 'node:buffer';
import { exportVRM, loadVRM, optimizeModel } from '@webxr-jp/avatar-optimizer';
import { createNodeAtlasRenderer, installNodePolyfills } from '@webxr-jp/avatar-optimizer/node';

// ライブラリの警告を stdout に寄せ、stderr には失敗の理由だけが出るようにする
console.warn = console.error = console.log;

const GLB_HEADER_SIZE = 20; // ファイルヘッダー 12 + JSON チャンクのヘッダー 8
const READABLE_IMAGE = /^(\x89PNG|\xff\xd8)/; // PNG と JPEG
const UNREADABLE_IMAGES = {
  KTX2: /^\xabKTX 20/,
  WebP: /^RIFF.{4}WEBP/s,
  AVIF: /^.{4}ftypavi[fs]/s,
};

/** Result から値を取り出す。失敗していたら理由を投げる */
function unwrap(result) {
  if (result.isErr()) throw new Error(result.error.message);
  return result.value;
}

/** GLB を JSON とバイナリーに分ける */
function parseGlb(file) {
  try {
    const jsonEnd = GLB_HEADER_SIZE + file.readUInt32LE(12);
    const json = JSON.parse(file.toString('utf-8', GLB_HEADER_SIZE, jsonEnd));
    return { json, bin: file.subarray(jsonEnd + 8) };
  } catch {
    throw new Error('Not a valid GLB (glTF 2.0) file');
  }
}

/** 材質が使うテクスチャを選ぶ（VRM 0.x では、サムネイルだけのものも textures に入っている） */
function findUsedTextures(json) {
  const used = new Set();
  // 材質の中では、拡張も含めて { index } の形でテクスチャを指す
  JSON.stringify(json.materials, (key, value) => {
    if (key === 'index') used.add(value);
    return value;
  });
  for (const { textureProperties } of json.extensions?.VRM?.materialProperties ?? []) {
    for (const index of Object.values(textureProperties ?? {})) used.add(index);
  }
  return (json.textures ?? []).filter((_, index) => used.has(index));
}

/** 模様に使われる画像の名前と中身を取り出す */
function readTextureImages(file) {
  const { json, bin } = parseGlb(file);

  return findUsedTextures(json).flatMap(({ source, extensions = {} }) => {
    // loadVRM が選ぶ順と同じ。KTX2 は、代わりの画像（source）があればそちらが使われる
    const index =
      extensions.EXT_texture_webp?.source ??
      extensions.EXT_texture_avif?.source ??
      source ??
      extensions.KHR_texture_basisu?.source;
    const image = json.images?.[index];
    const view = json.bufferViews?.[image?.bufferView];
    if (!view && !image?.uri) return []; // 参照が壊れたファイルは loadVRM がエラーにする

    const start = view?.byteOffset ?? 0;
    const bytes = view
      ? bin.subarray(start, start + view.byteLength)
      : Buffer.from(image.uri.split(',')[1] ?? '', 'base64');
    return [{ name: image.name || `image ${index}`, bytes }];
  });
}

/** Node.js で読めない形式の画像があれば、理由を投げる */
function assertReadableImages(images) {
  for (const { bytes } of images) {
    const head = bytes.toString('latin1', 0, 16);
    if (READABLE_IMAGE.test(head)) continue;

    const format = Object.keys(UNREADABLE_IMAGES).find((key) => UNREADABLE_IMAGES[key].test(head));
    throw new Error(
      `The VRM contains ${format ?? 'unsupported or broken'} images, which this command cannot read (only PNG and JPEG are supported). ` +
        'If the VRM is already optimized, use the original file, or upload it from the browser.'
    );
  }
}

/** 画像の読み込みの失敗を覚えておく配列を返す */
function recordImageFailures() {
  const failures = [];
  const { createImageBitmap } = globalThis;
  globalThis.createImageBitmap = async (source, options) => {
    try {
      return await createImageBitmap(source, options);
    } catch (error) {
      failures.push({ source, error });
      throw error;
    }
  };
  return failures;
}

/** 模様に使われる画像の読み込みに失敗していたら、理由を投げる */
async function assertImagesLoaded(images, failures) {
  for (const { source, error } of failures) {
    const failed = Buffer.from(await source.arrayBuffer());
    const image = images.find(({ bytes }) => bytes.equals(failed));
    if (!image) continue; // サムネイルだけの画像

    throw new Error(
      `The VRM contains an image that this command could not read: ${image.name} (${error.message}). ` +
        'Export the VRM again, or upload it from the browser.'
    );
  }
}

/** WebGPU の描画環境を作る。使えない環境ではここで失敗する */
async function createRenderer() {
  try {
    // 対応するバイナリが無い環境では読み込みで失敗するため、理由を出せるようここで読み込む
    const { create, globals } = await import('webgpu');
    Object.assign(globalThis, globals);
    installNodePolyfills();
    return unwrap(await createNodeAtlasRenderer({ gpu: create([]) }));
  } catch (error) {
    throw new Error(`WebGPU is not available: ${error.message}`);
  }
}

/** 設定は、ブラウザからアップロードするときの最適化と同じにする */
async function optimize(input, output) {
  const file = fs.readFileSync(input);
  // loadVRM は画像を読めなくても成功を返す。模様の抜けたファイルを作らないよう、前後で確かめる
  const images = readTextureImages(file);
  assertReadableImages(images);

  const renderer = await createRenderer();
  const failures = recordImageFailures();
  const { buffer, byteOffset, byteLength } = file;
  const vrm = unwrap(await loadVRM(buffer.slice(byteOffset, byteOffset + byteLength)));
  await assertImagesLoaded(images, failures);

  unwrap(
    await optimizeModel(vrm, {
      migrateVRM0ToVRM1: vrm.meta?.metaVersion === '0',
      atlas: { defaultResolution: 512, renderer },
      simplify: { targetRatio: 1.0 },
    })
  );
  vrm.scene.updateMatrixWorld(true);

  const exported = unwrap(
    await exportVRM(vrm, {
      binary: true,
      textureCompression: { quality: 2, generateMipmaps: true, supercompression: true },
    })
  );
  fs.writeFileSync(output, new Uint8Array(exported));
  renderer.dispose();
}

const [input, output] = process.argv.slice(2);

try {
  await optimize(input, output);
} catch (error) {
  // 書き終えてから終わる（GPU の後始末を待って止まらないよう、exit で終える）
  process.stderr.write(`${error.message}\n`, () => process.exit(1));
}
