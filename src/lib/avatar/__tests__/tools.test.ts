import { describe, it, expect, beforeEach, afterAll, jest } from '@jest/globals';
import fs from 'node:fs/promises';
import path from 'node:path';
import { EventEmitter } from 'node:events';

/** テスト用の一時フォルダーを作る（jest.mock の中から呼ぶため require で読む） */
function mockTempDir(name: string): string {
  const { mkdtempSync } = jest.requireActual<typeof import('node:fs')>('node:fs');
  const { tmpdir } = jest.requireActual<typeof import('node:os')>('node:os');
  return mkdtempSync(`${tmpdir()}/xrift-avatar-tools-test-${name}-`);
}

jest.mock('chalk', () => ({ __esModule: true, default: { gray: String } }));
jest.mock('node:child_process', () => ({ spawn: jest.fn() }));
jest.mock('../../constants.js', () => ({ CONFIG_DIR: mockTempDir('config') }));
jest.mock('../tools-source.js', () => ({ TOOLS_SOURCE_DIR: mockTempDir('source') }));

import { spawn } from 'node:child_process';
import { CONFIG_DIR } from '../../constants.js';
import { TOOLS_SOURCE_DIR } from '../tools-source.js';
import { installAvatarTools, isAvatarToolsInstalled, optimizeAvatar } from '../tools.js';

const TOOLS_DIR = path.join(CONFIG_DIR, 'avatar-tools');
const spawnMock = spawn as unknown as jest.Mock<(...args: unknown[]) => unknown>;

/** 次に動かすプロセスの結果を決める */
function mockProcess(code: number, stderr = '', onRun?: (args: string[]) => Promise<void>): void {
  spawnMock.mockImplementationOnce((_command, args) => {
    const child = Object.assign(new EventEmitter(), { stderr: new EventEmitter() });
    setImmediate(async () => {
      await onRun?.(args as string[]);
      child.stderr.emit('data', stderr);
      child.emit('close', code, null);
    });
    return child;
  });
}

describe('avatar/tools', () => {
  beforeEach(async () => {
    spawnMock.mockReset();
    await fs.rm(TOOLS_DIR, { recursive: true, force: true });
    for (const file of ['package.json', 'package-lock.json', 'optimize.mjs']) {
      await fs.writeFile(path.join(TOOLS_SOURCE_DIR, file), `${file} v1`);
    }
  });

  afterAll(async () => {
    await fs.rm(CONFIG_DIR, { recursive: true, force: true });
    await fs.rm(TOOLS_SOURCE_DIR, { recursive: true, force: true });
  });

  it('導入が成功すると目印が付き、次からは導入済みになる', async () => {
    expect(await isAvatarToolsInstalled()).toBe(false);

    mockProcess(0);
    await installAvatarTools();

    expect(spawnMock).toHaveBeenCalledWith(
      'npm ci --ignore-scripts --no-audit --no-fund',
      [],
      expect.objectContaining({ cwd: TOOLS_DIR, shell: true })
    );
    expect(await fs.readFile(path.join(TOOLS_DIR, 'optimize.mjs'), 'utf-8')).toBe(
      'optimize.mjs v1'
    );
    expect(await isAvatarToolsInstalled()).toBe(true);
  });

  it.each(['package.json', 'package-lock.json', 'optimize.mjs'])(
    '同梱の %s が変わったら未導入とみなし、古いフォルダーを消して入れ直す',
    async (file) => {
      mockProcess(0);
      await installAvatarTools();
      await fs.writeFile(path.join(TOOLS_DIR, 'old-file'), '');

      await fs.writeFile(path.join(TOOLS_SOURCE_DIR, file), 'v2');
      expect(await isAvatarToolsInstalled()).toBe(false);

      mockProcess(0);
      await installAvatarTools();
      expect(await isAvatarToolsInstalled()).toBe(true);
      await expect(fs.access(path.join(TOOLS_DIR, 'old-file'))).rejects.toThrow();
    }
  );

  it('npm が失敗したら、警告を除いた要点を出し、未導入のままにする', async () => {
    mockProcess(1, 'npm warn deprecated foo\nnpm error code ENOSPC\nnpm error no space left\n');

    await expect(installAvatarTools()).rejects.toThrow(
      'Failed to install the avatar optimizer:\nnpm error code ENOSPC\nnpm error no space left'
    );
    expect(await isAvatarToolsInstalled()).toBe(false);
  });

  it('最適化した結果を返し、一時ファイルを消す', async () => {
    let outputPath = '';
    mockProcess(0, '', async (args) => {
      outputPath = args.at(-1) as string;
      await fs.writeFile(outputPath, 'optimized');
    });

    const data = await optimizeAvatar('/tmp/a b.vrm');

    expect(Buffer.from(data).toString()).toBe('optimized');
    expect(spawnMock).toHaveBeenCalledWith(
      process.execPath,
      ['--no-warnings', path.join(TOOLS_DIR, 'optimize.mjs'), '/tmp/a b.vrm', outputPath],
      expect.anything()
    );
    await expect(fs.access(path.dirname(outputPath))).rejects.toThrow();
  });

  it('最適化に失敗したら、stderr の理由を投げて一時ファイルを消す', async () => {
    let outputPath = '';
    mockProcess(1, 'WebGPU is not available: no adapter\n', async (args) => {
      outputPath = args.at(-1) as string;
    });

    await expect(optimizeAvatar('/tmp/a.vrm')).rejects.toThrow(
      /^WebGPU is not available: no adapter$/
    );
    await expect(fs.access(path.dirname(outputPath))).rejects.toThrow();
  });

  it('理由を出さずに落ちたときは、終了コードを出す', async () => {
    mockProcess(3);
    await expect(optimizeAvatar('/tmp/a.vrm')).rejects.toThrow('Process exited with code 3');
  });
});
