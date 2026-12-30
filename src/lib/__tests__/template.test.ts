import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

jest.mock('giget', () => ({
  downloadTemplate: jest.fn(),
}));

jest.mock('ora', () => {
  const mockSpinner = {
    start: jest.fn().mockReturnThis(),
    succeed: jest.fn().mockReturnThis(),
    fail: jest.fn().mockReturnThis(),
  };
  const ora = () => mockSpinner;
  return { __esModule: true, default: ora };
});

import { downloadTemplate as gigetDownload } from 'giget';
import { customizeProject, downloadTemplate } from '../template.js';

const mockGigetDownload = gigetDownload as jest.MockedFunction<typeof gigetDownload>;

describe('template - downloadTemplate', () => {
  let testDir: string;
  let destination: string;
  let extractedDir: string | undefined;

  /**
   * giget の代わりに、指定した中身のテンプレートを展開先へ書き出す
   */
  const mockTemplate = (files: Record<string, string>) => {
    mockGigetDownload.mockImplementation(async (source, options) => {
      const dir = options?.dir as string;
      extractedDir = dir;
      for (const [name, content] of Object.entries(files)) {
        const filePath = path.join(dir, name);
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        await fs.writeFile(filePath, content);
      }
      return { name: 'template', tar: '', source, dir };
    });
  };

  const exists = (target: string) =>
    fs.access(target).then(
      () => true,
      () => false
    );

  beforeEach(async () => {
    testDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xrift-download-test-'));
    destination = path.join(testDir, 'my-project');
    extractedDir = undefined;
  });

  afterEach(async () => {
    mockGigetDownload.mockReset();
    await fs.rm(testDir, { recursive: true, force: true });
  });

  it.each([
    ['ワールド', 'world.json'],
    ['アイテム', 'item.json'],
  ])('テンプレートの%sの ID（.xrift/%s）を持ち込まない', async (_type, metaFile) => {
    mockTemplate({
      'package.json': '{}',
      [`.xrift/${metaFile}`]: '{"id":"template-id"}',
    });

    await downloadTemplate('owner/repo', destination);

    expect(await exists(path.join(destination, 'package.json'))).toBe(true);
    expect(await exists(path.join(destination, '.xrift'))).toBe(false);
  });

  it('.xrift 以外のファイルは、隠しファイルや下の階層も含めてそのまま入る', async () => {
    mockTemplate({
      '.gitignore': 'node_modules',
      'src/World.tsx': 'export const World = 1',
      'xrift.json': '{"world":{}}',
      '.xrift/world.json': '{"id":"template-id"}',
    });

    await downloadTemplate('owner/repo', destination);

    expect(await fs.readFile(path.join(destination, '.gitignore'), 'utf-8')).toBe('node_modules');
    expect(await fs.readFile(path.join(destination, 'src/World.tsx'), 'utf-8')).toBe(
      'export const World = 1'
    );
    expect(await fs.readFile(path.join(destination, 'xrift.json'), 'utf-8')).toBe('{"world":{}}');
  });

  it('既存のフォルダに作るとき、元からある .xrift と無関係のファイルは残り、同名のファイルは上書きされる', async () => {
    await fs.mkdir(path.join(destination, '.xrift'), { recursive: true });
    await fs.writeFile(path.join(destination, '.xrift/world.json'), '{"id":"my-id"}');
    await fs.writeFile(path.join(destination, 'note.txt'), 'mine');
    await fs.writeFile(path.join(destination, 'package.json'), 'old');
    mockTemplate({
      'package.json': 'new',
      '.xrift/world.json': '{"id":"template-id"}',
    });

    await downloadTemplate('owner/repo', destination);

    expect(await fs.readFile(path.join(destination, '.xrift/world.json'), 'utf-8')).toBe(
      '{"id":"my-id"}'
    );
    expect(await fs.readFile(path.join(destination, 'note.txt'), 'utf-8')).toBe('mine');
    expect(await fs.readFile(path.join(destination, 'package.json'), 'utf-8')).toBe('new');
  });

  it('終わったら一時フォルダを消す', async () => {
    mockTemplate({ 'package.json': '{}' });

    await downloadTemplate('owner/repo', destination);

    expect(extractedDir).toBeDefined();
    expect(extractedDir).not.toBe(destination);
    expect(await exists(path.dirname(extractedDir!))).toBe(false);
  });

  it('ダウンロードに失敗したらエラーを投げ、展開先にも一時フォルダにも何も残さない', async () => {
    mockGigetDownload.mockImplementation(async (_source, options) => {
      extractedDir = options?.dir as string;
      throw new Error('network error');
    });

    await expect(downloadTemplate('owner/repo', destination)).rejects.toThrow('network error');

    expect(await exists(destination)).toBe(false);
    expect(await exists(path.dirname(extractedDir!))).toBe(false);
  });
});

describe('template - customizeProject', () => {
  let testDir: string;

  beforeEach(async () => {
    testDir = path.join(os.tmpdir(), `xrift-template-test-${Date.now()}`);
    await fs.mkdir(testDir, { recursive: true });
  });

  afterEach(async () => {
    try {
      await fs.rm(testDir, { recursive: true, force: true });
    } catch {
      // 削除失敗は無視
    }
  });

  describe('xrift.json の更新', () => {
    it('worldTitle と worldDescription が xrift.json に書き込まれる', async () => {
      const xriftJson = { world: { distDir: './dist' } };
      await fs.writeFile(
        path.join(testDir, 'xrift.json'),
        JSON.stringify(xriftJson, null, 2)
      );

      await customizeProject('my-world', testDir, 'My Cool World', 'A test world');

      const result = JSON.parse(
        await fs.readFile(path.join(testDir, 'xrift.json'), 'utf-8')
      );
      expect(result.world.title).toBe('My Cool World');
      expect(result.world.description).toBe('A test world');
      expect(result.world.distDir).toBe('./dist');
    });

    it('worldDescription が空の場合、description は設定されない', async () => {
      const xriftJson = { world: { distDir: './dist' } };
      await fs.writeFile(
        path.join(testDir, 'xrift.json'),
        JSON.stringify(xriftJson, null, 2)
      );

      await customizeProject('my-world', testDir, 'Title Only', '');

      const result = JSON.parse(
        await fs.readFile(path.join(testDir, 'xrift.json'), 'utf-8')
      );
      expect(result.world.title).toBe('Title Only');
      expect(result.world.description).toBeUndefined();
    });

    it('xrift.json に world キーがない場合でも正しく作成される', async () => {
      const xriftJson = {};
      await fs.writeFile(
        path.join(testDir, 'xrift.json'),
        JSON.stringify(xriftJson, null, 2)
      );

      await customizeProject('my-world', testDir, 'New World', 'desc');

      const result = JSON.parse(
        await fs.readFile(path.join(testDir, 'xrift.json'), 'utf-8')
      );
      expect(result.world.title).toBe('New World');
      expect(result.world.description).toBe('desc');
    });

    it('xrift.json が存在しない場合はエラーにならない', async () => {
      await expect(
        customizeProject('my-world', testDir, 'Title', 'desc')
      ).resolves.not.toThrow();
    });
  });

  describe('index.html の title 更新', () => {
    it('XRift Test World テンプレートの title が worldTitle に置換される', async () => {
      await fs.writeFile(
        path.join(testDir, 'index.html'),
        '<html><head><title>XRift Test World</title></head></html>'
      );

      await customizeProject('my-world', testDir, 'My World Title', '');

      const html = await fs.readFile(path.join(testDir, 'index.html'), 'utf-8');
      expect(html).toContain('<title>My World Title</title>');
      expect(html).not.toContain('XRift Test World');
    });

    it('XRift World Template の title が worldTitle に置換される', async () => {
      await fs.writeFile(
        path.join(testDir, 'index.html'),
        '<html><head><title>XRift World Template</title></head></html>'
      );

      await customizeProject('my-world', testDir, 'Custom Title', '');

      const html = await fs.readFile(path.join(testDir, 'index.html'), 'utf-8');
      expect(html).toContain('<title>Custom Title</title>');
      expect(html).not.toContain('XRift World Template');
    });

    it('日本語タイトルが正しく設定される', async () => {
      await fs.writeFile(
        path.join(testDir, 'index.html'),
        '<html><head><title>XRift Test World</title></head></html>'
      );
      const xriftJson = { world: { distDir: './dist' } };
      await fs.writeFile(
        path.join(testDir, 'xrift.json'),
        JSON.stringify(xriftJson, null, 2)
      );

      await customizeProject('my-world', testDir, 'テストワールド', '日本語の説明');

      const html = await fs.readFile(path.join(testDir, 'index.html'), 'utf-8');
      expect(html).toContain('<title>テストワールド</title>');

      const result = JSON.parse(
        await fs.readFile(path.join(testDir, 'xrift.json'), 'utf-8')
      );
      expect(result.world.title).toBe('テストワールド');
      expect(result.world.description).toBe('日本語の説明');
    });
  });

  describe('package.json の更新', () => {
    it('テンプレートのパッケージ名が projectName に置換される', async () => {
      const packageJson = {
        name: '@xrift/test-world',
        version: '1.0.0',
      };
      await fs.writeFile(
        path.join(testDir, 'package.json'),
        JSON.stringify(packageJson, null, 2)
      );

      await customizeProject('cool-world', testDir, 'Cool World', '');

      const result = JSON.parse(
        await fs.readFile(path.join(testDir, 'package.json'), 'utf-8')
      );
      expect(result.name).toBe('@xrift/cool-world');
      expect(result.version).toBe('0.1.0');
    });
  });
});
