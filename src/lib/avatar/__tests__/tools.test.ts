import { describe, it, expect, beforeEach, afterEach, afterAll, jest } from '@jest/globals';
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

const TOOLS_ROOT = path.join(CONFIG_DIR, 'avatar-tools');
const HASH_NAME = /^[0-9a-f]{16}$/;
const spawnMock = spawn as unknown as jest.Mock<(...args: unknown[]) => unknown>;

/** 次に動かすプロセスの結果を決める */
function mockProcess(
  code: number,
  stderr = '',
  onRun?: (args: string[], cwd: string) => Promise<void>
): void {
  spawnMock.mockImplementationOnce((_command, args, options) => {
    const child = Object.assign(new EventEmitter(), { stderr: new EventEmitter() });
    setImmediate(async () => {
      await onRun?.(args as string[], (options as { cwd: string }).cwd);
      child.stderr.emit('data', stderr);
      child.emit('close', code, null);
    });
    return child;
  });
}

/** npm ci の代わりに、誰が導入したかを node_modules に残す */
function mockNpm(owner: string, beforeFinish?: () => Promise<void>): void {
  mockProcess(0, '', async (_args, cwd) => {
    await fs.mkdir(path.join(cwd, 'node_modules'));
    await beforeFinish?.();
    await fs.writeFile(path.join(cwd, 'node_modules', 'owner'), owner);
  });
}

/** 完成したツールが 1 つだけあることを確かめ、その場所を返す */
async function getOnlyToolsDir(): Promise<string> {
  const names = await fs.readdir(TOOLS_ROOT);
  expect(names).toEqual([expect.stringMatching(HASH_NAME)]);
  return path.join(TOOLS_ROOT, names[0]);
}

describe('avatar/tools', () => {
  beforeEach(async () => {
    spawnMock.mockReset();
    await fs.rm(TOOLS_ROOT, { recursive: true, force: true });
    for (const file of ['package.json', 'package-lock.json', 'optimize.mjs']) {
      await fs.writeFile(path.join(TOOLS_SOURCE_DIR, file), `${file} v1`);
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await fs.rm(CONFIG_DIR, { recursive: true, force: true });
    await fs.rm(TOOLS_SOURCE_DIR, { recursive: true, force: true });
  });

  it('一時フォルダーで導入してから完成の場所へ移し、次からは導入済みになる', async () => {
    expect(await isAvatarToolsInstalled()).toBe(false);

    mockNpm('a');
    await installAvatarTools();

    expect(spawnMock).toHaveBeenCalledWith(
      'npm ci --ignore-scripts --no-audit --no-fund',
      [],
      expect.objectContaining({
        cwd: expect.stringContaining(path.join(TOOLS_ROOT, 'tmp-')),
        shell: true,
      })
    );
    const toolsDir = await getOnlyToolsDir();
    expect((await fs.readdir(toolsDir)).sort()).toEqual([
      'node_modules',
      'optimize.mjs',
      'package-lock.json',
      'package.json',
    ]);
    expect(await fs.readFile(path.join(toolsDir, 'optimize.mjs'), 'utf-8')).toBe('optimize.mjs v1');
    expect(await isAvatarToolsInstalled()).toBe(true);
  });

  it.each(['package.json', 'package-lock.json', 'optimize.mjs'])(
    '同梱の %s が変わったら未導入とみなし、入れ直して古いほうを消す',
    async (file) => {
      mockNpm('v1');
      await installAvatarTools();
      const oldDir = await getOnlyToolsDir();

      await fs.writeFile(path.join(TOOLS_SOURCE_DIR, file), 'v2');
      expect(await isAvatarToolsInstalled()).toBe(false);

      mockNpm('v2');
      await installAvatarTools();
      expect(await isAvatarToolsInstalled()).toBe(true);
      expect(await getOnlyToolsDir()).not.toBe(oldDir);
    }
  );

  it('同時に導入しても、どちらも成功し、完成したフォルダーが 1 つ残る', async () => {
    // 両方の npm が動き出すまで、どちらも終わらせない
    let started = 0;
    let release = () => {};
    const bothStarted = new Promise<void>((resolve) => (release = resolve));
    const waitForBoth = async () => {
      if (++started === 2) release();
      await bothStarted;
    };
    mockNpm('a', waitForBoth);
    mockNpm('b', waitForBoth);

    await Promise.all([installAvatarTools(), installAvatarTools()]);

    const toolsDir = await getOnlyToolsDir();
    expect(await fs.readFile(path.join(toolsDir, 'node_modules', 'owner'), 'utf-8')).toMatch(
      /^[ab]$/
    );
    expect(await isAvatarToolsInstalled()).toBe(true);
  });

  it('導入中にほかのプロセスが先に置いていたら、自分の分を捨てる', async () => {
    mockNpm('late', async () => {
      mockNpm('first');
      await installAvatarTools();
    });
    await installAvatarTools();

    const toolsDir = await getOnlyToolsDir();
    expect(await fs.readFile(path.join(toolsDir, 'node_modules', 'owner'), 'utf-8')).toBe('first');
  });

  it('一時的に移せないときは、少し待ってやり直す', async () => {
    const rename = jest
      .spyOn(fs, 'rename')
      .mockRejectedValueOnce(Object.assign(new Error('EPERM'), { code: 'EPERM' }));

    mockNpm('a');
    await installAvatarTools();

    expect(rename).toHaveBeenCalledTimes(2);
    await getOnlyToolsDir();
  });

  it('待っても変わらない理由で移せないときは、すぐに失敗し、何も残さない', async () => {
    const rename = jest
      .spyOn(fs, 'rename')
      .mockRejectedValueOnce(Object.assign(new Error('EROFS: read-only'), { code: 'EROFS' }));

    mockNpm('a');
    await expect(installAvatarTools()).rejects.toThrow(
      'Failed to install the avatar optimizer:\nEROFS: read-only'
    );

    expect(rename).toHaveBeenCalledTimes(1);
    expect(await fs.readdir(TOOLS_ROOT)).toEqual([]);
  });

  it('導入できたら古いものを片付け、導入中かもしれない一時フォルダーは残す', async () => {
    for (const name of ['0123456789abcdef', 'node_modules', 'tmp-old', 'tmp-new']) {
      await fs.mkdir(path.join(TOOLS_ROOT, name, 'child'), { recursive: true });
    }
    await fs.writeFile(path.join(TOOLS_ROOT, 'package.json'), '');
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await fs.utimes(path.join(TOOLS_ROOT, 'tmp-old'), twoHoursAgo, twoHoursAgo);

    mockNpm('a');
    await installAvatarTools();

    expect((await fs.readdir(TOOLS_ROOT)).sort()).toEqual([
      expect.stringMatching(HASH_NAME),
      'tmp-new',
    ]);
    expect(await isAvatarToolsInstalled()).toBe(true);
  });

  it('npm が失敗したら、警告を除いた要点を出し、何も残さない', async () => {
    mockProcess(1, 'npm warn deprecated foo\nnpm error code ENOSPC\nnpm error no space left\n');

    await expect(installAvatarTools()).rejects.toThrow(
      'Failed to install the avatar optimizer:\nnpm error code ENOSPC\nnpm error no space left'
    );
    expect(await isAvatarToolsInstalled()).toBe(false);
    expect(await fs.readdir(TOOLS_ROOT)).toEqual([]);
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
      ['--no-warnings', expect.stringMatching(/optimize\.mjs$/), '/tmp/a b.vrm', outputPath],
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
