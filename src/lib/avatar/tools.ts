import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawn, type SpawnOptions } from 'node:child_process';
import { CONFIG_DIR } from '../constants.js';
import { getVerbose } from '../logger.js';
import { TOOLS_SOURCE_DIR } from './tools-source.js';

/**
 * アバターの最適化ツール
 *
 * 依存が約 300MB あるため CLI の dependencies には入れず、初めて使うときに
 * ~/.xrift/avatar-tools へ入れる。
 *
 * 依存の版を変えるときは、avatar-tools/ で次を実行して lock を作り直す:
 *   npm install --package-lock-only --ignore-scripts --registry=https://registry.npmjs.org/
 */
const TOOL_FILES = ['package.json', 'package-lock.json', 'optimize.mjs'];
const TOOLS_DIR = path.join(CONFIG_DIR, 'avatar-tools');
// 導入が最後まで終わった目印。中身は TOOL_FILES のハッシュ
const MARKER_FILE = path.join(TOOLS_DIR, '.installed');

// 引数は固定値だけにする（Windows の npm は npm.cmd で、シェル経由でないと起動できないため）
const NPM_COMMAND = 'npm ci --ignore-scripts --no-audit --no-fund';
const NPM_ERROR_LINES = 5;

/**
 * この CLI に同梱されたものと同じツールが導入済みか
 */
export async function isAvatarToolsInstalled(): Promise<boolean> {
  const marker = await fs.readFile(MARKER_FILE, 'utf-8').catch(() => null);
  return marker === (await hashToolFiles());
}

/**
 * ツールを入れる。途中で止まったものや古いものが残っていれば、消して入れ直す
 */
export async function installAvatarTools(): Promise<void> {
  await fs.rm(TOOLS_DIR, { recursive: true, force: true });
  await fs.mkdir(TOOLS_DIR, { recursive: true });
  for (const file of TOOL_FILES) {
    await fs.copyFile(path.join(TOOLS_SOURCE_DIR, file), path.join(TOOLS_DIR, file));
  }

  try {
    await run(NPM_COMMAND, [], { cwd: TOOLS_DIR, shell: true });
  } catch (error) {
    throw new Error(
      `Failed to install the avatar optimizer:\n${summarizeNpmError((error as Error).message)}`
    );
  }

  await fs.writeFile(MARKER_FILE, await hashToolFiles());
}

/**
 * VRM を最適化し、結果の中身を返す
 */
export async function optimizeAvatar(inputPath: string): Promise<Uint8Array<ArrayBuffer>> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xrift-avatar-'));
  try {
    const outputPath = path.join(tempDir, 'avatar.vrm');
    // Node.js 自身の警告が失敗の理由に混ざらないように --no-warnings を付ける
    await run(process.execPath, [
      '--no-warnings',
      path.join(TOOLS_DIR, 'optimize.mjs'),
      inputPath,
      outputPath,
    ]);
    return await fs.readFile(outputPath);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

/**
 * 同梱ファイルの内容からハッシュを作る
 */
async function hashToolFiles(): Promise<string> {
  const hash = createHash('sha256');
  for (const file of TOOL_FILES) {
    hash.update(await fs.readFile(path.join(TOOLS_SOURCE_DIR, file)));
  }
  return hash.digest('hex');
}

/**
 * npm の出力から、失敗の理由にあたる先頭の数行を取り出す
 */
function summarizeNpmError(output: string): string {
  return output
    .split('\n')
    .filter((line) => line.trim() && !/^npm warn/i.test(line))
    .slice(0, NPM_ERROR_LINES)
    .join('\n');
}

/**
 * 別プロセスを動かして終わるまで待つ。失敗したら stderr の内容を理由にして投げる
 */
function run(command: string, args: string[], options: SpawnOptions = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      ...options,
      stdio: ['ignore', getVerbose() ? 'inherit' : 'ignore', 'pipe'],
    });

    let stderr = '';
    child.stderr?.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code === 0) return resolve();
      reject(new Error(stderr.trim() || `Process exited with ${signal ?? `code ${code}`}`));
    });
  });
}
