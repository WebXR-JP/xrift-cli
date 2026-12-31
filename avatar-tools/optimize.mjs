/**
 * VRM を XRift 向けに最適化する（xrift upload avatar から別プロセスで呼ばれる）
 *
 * 使い方: node optimize.mjs <input> <output>
 * ログは stdout、失敗の理由だけを stderr に出し、失敗したら終了コード 1 で終わる。
 */
import fs from 'node:fs';
import { exportVRM, loadVRM, optimizeModel } from '@webxr-jp/avatar-optimizer';
import { createNodeAtlasRenderer, installNodePolyfills } from '@webxr-jp/avatar-optimizer/node';

// ライブラリの警告を stdout に寄せ、stderr には失敗の理由だけが出るようにする
console.warn = console.error = console.log;

/** Result から値を取り出す。失敗していたら理由を投げる */
function unwrap(result) {
  if (result.isErr()) throw new Error(result.error.message);
  return result.value;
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
  const renderer = await createRenderer();
  const { buffer, byteOffset, byteLength } = fs.readFileSync(input);

  const vrm = unwrap(await loadVRM(buffer.slice(byteOffset, byteOffset + byteLength)));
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
