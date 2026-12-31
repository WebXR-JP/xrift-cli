import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawn, type SpawnOptions } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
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
// この下に、導入を終えたツールを TOOL_FILES のハッシュを名前にしたフォルダーで置く
const TOOLS_ROOT = path.join(CONFIG_DIR, 'avatar-tools');
const HASH_LENGTH = 16; // Windows のパスの長さの上限に当たりにくいよう短くする
const TEMP_PREFIX = 'tmp-';
// これより新しい一時フォルダーは、ほかのプロセスが導入中かもしれない
const TEMP_MAX_AGE = 60 * 60 * 1000;

const RENAME_ATTEMPTS = 20;
const RENAME_INTERVAL = 500;
const RENAME_RETRY_CODES = ['EPERM', 'EBUSY', 'EACCES'];

// 引数は固定値だけにする（Windows の npm は npm.cmd で、シェル経由でないと起動できないため）
const NPM_COMMAND = 'npm ci --ignore-scripts --no-audit --no-fund';
const NPM_ERROR_LINES = 5;

/**
 * この CLI に同梱されたものと同じツールが導入済みか
 */
export async function isAvatarToolsInstalled(): Promise<boolean> {
  return exists(await resolveToolsDir());
}

/**
 * ツールを入れる
 *
 * 同時に動いたほかのプロセスと混ざらないよう、一時フォルダーで導入を終えてから完成の場所へ移す。
 */
export async function installAvatarTools(): Promise<void> {
  const toolsDir = await resolveToolsDir();
  await fs.mkdir(TOOLS_ROOT, { recursive: true });
  const tempDir = await fs.mkdtemp(path.join(TOOLS_ROOT, TEMP_PREFIX));

  try {
    for (const file of TOOL_FILES) {
      await fs.copyFile(path.join(TOOLS_SOURCE_DIR, file), path.join(tempDir, file));
    }
    await run(NPM_COMMAND, [], { cwd: tempDir, shell: true });
    await placeTools(tempDir, toolsDir);
  } catch (error) {
    throw new Error(
      `Failed to install the avatar optimizer:\n${summarizeNpmError((error as Error).message)}`
    );
  } finally {
    // 移し終えていれば何も残っていない。消せなくても導入の結果には影響させない
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }

  await removeOldTools(toolsDir);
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
      path.join(await resolveToolsDir(), 'optimize.mjs'),
      inputPath,
      outputPath,
    ]);
    return await fs.readFile(outputPath);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

/**
 * 導入を終えたツールの場所。同梱ファイルの内容が変わると別の場所になる
 */
async function resolveToolsDir(): Promise<string> {
  const hash = createHash('sha256');
  for (const file of TOOL_FILES) {
    hash.update(await fs.readFile(path.join(TOOLS_SOURCE_DIR, file)));
  }
  return path.join(TOOLS_ROOT, hash.digest('hex').slice(0, HASH_LENGTH));
}

/**
 * 導入を終えたフォルダーを完成の場所へ移す。ほかのプロセスが先に置いていたら、そちらを使う
 */
async function placeTools(tempDir: string, toolsDir: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fs.rename(tempDir, toolsDir);
    } catch (error) {
      if (await exists(toolsDir)) return;

      // Windows では、ウイルス対策ソフトなどがファイルを掴んでいる間は移せない
      const { code = '' } = error as NodeJS.ErrnoException;
      if (attempt === RENAME_ATTEMPTS || !RENAME_RETRY_CODES.includes(code)) throw error;
      await sleep(RENAME_INTERVAL);
    }
  }
}

/**
 * いまのツール以外（古い版や、途中で止まった導入の残り）を消す。消せないものは無視する
 */
async function removeOldTools(toolsDir: string): Promise<void> {
  const names = await fs.readdir(TOOLS_ROOT).catch(() => []);
  await Promise.allSettled(
    names.map(async (name) => {
      const target = path.join(TOOLS_ROOT, name);
      if (target === toolsDir) return;
      if (name.startsWith(TEMP_PREFIX)) {
        const { mtimeMs } = await fs.stat(target);
        if (Date.now() - mtimeMs < TEMP_MAX_AGE) return;
      }
      await fs.rm(target, { recursive: true, force: true });
    })
  );
}

/**
 * ファイルやフォルダーがあるか
 */
function exists(target: string): Promise<boolean> {
  return fs.access(target).then(
    () => true,
    () => false
  );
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
