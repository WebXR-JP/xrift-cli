import path from 'node:path';
import chalk from 'chalk';
import ora from 'ora';
import { getVerifiedToken } from '../api.js';
import { FRONTEND_URL } from '../constants.js';
import { uploadAvatarFile } from './api.js';
import { formatFileSize, resolveAvatarName, toVrmFileName, validateVrmFile } from './file.js';
import { installAvatarTools, isAvatarToolsInstalled, optimizeAvatar } from './tools.js';

/**
 * アバターを新規アップロード
 *
 * 失敗の理由は呼び出し側（コマンド）が 1 回だけ表示する。ここではどの段階で失敗したかだけを示す。
 */
export async function uploadAvatar(file: string, nameOption?: string): Promise<void> {
  console.log(chalk.blue('🧍 Starting avatar upload\n'));

  const filePath = path.resolve(file);
  const name = resolveAvatarName(filePath, nameOption);

  // 1. ファイルを検証
  const originalSize = await withSpinner(
    'Validating VRM file...',
    () => validateVrmFile(filePath),
    () => 'VRM file validated'
  );

  // 2. 認証トークンを取得（時間のかかる最適化より前に確かめる）
  const token = await withSpinner(
    'Verifying credentials...',
    getVerifiedToken,
    () => 'Credentials verified'
  );

  // 3. 最適化ツールを用意
  if (!(await isAvatarToolsInstalled())) {
    await withSpinner(
      'Installing the avatar optimizer (first time only, about 300 MB)...',
      installAvatarTools,
      () => 'Avatar optimizer installed'
    );
  }

  // 4. 最適化
  const data = await withSpinner(
    'Optimizing avatar...',
    () => optimizeAvatar(filePath),
    ({ byteLength }) =>
      `Avatar optimized: ${formatFileSize(originalSize)} → ${formatFileSize(byteLength)}`
  );

  // 5. アップロード（仕上げの処理はサーバー側で行われる）
  const avatar = await withSpinner(
    'Uploading avatar...',
    () => uploadAvatarFile(token, { name, fileName: toVrmFileName(filePath), data }),
    () => 'Avatar uploaded'
  );

  console.log(chalk.green(`\n✅ Avatar upload complete: ${avatar.name}`));
  console.log(`   ${FRONTEND_URL}/settings/avatar/${avatar.id}`);
}

/**
 * スピナーを出しながら処理を実行する
 */
async function withSpinner<T>(
  text: string,
  task: () => Promise<T>,
  successText: (result: T) => string
): Promise<T> {
  const spinner = ora(text).start();
  try {
    const result = await task();
    spinner.succeed(chalk.green(successText(result)));
    return result;
  } catch (error) {
    spinner.fail();
    throw error;
  }
}
