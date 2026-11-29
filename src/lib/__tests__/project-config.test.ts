import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DEFAULT_IGNORE_PATTERNS, filterFiles } from '@xrift/sdk';
import {
  loadProjectConfig,
  loadWorldMetadata,
  saveWorldMetadata,
  scanDirectory,
  validateDistDir,
} from '../project-config.js';
import type { XriftConfig, WorldMetadata } from '../../types/index.js';

describe('project-config', () => {
  let testDir: string;

  beforeEach(async () => {
    // テスト用の一時ディレクトリを作成
    testDir = path.join(os.tmpdir(), `xrift-project-test-${Date.now()}`);
    await fs.mkdir(testDir, { recursive: true });
  });

  afterEach(async () => {
    // テスト用ディレクトリを削除
    try {
      await fs.rm(testDir, { recursive: true, force: true });
    } catch {
      // 削除失敗は無視
    }
  });

  describe('loadProjectConfig', () => {
    it('正しい設定ファイルを読み込める', async () => {
      const config: XriftConfig = {
        world: {
          distDir: './dist',
        },
      };

      await fs.writeFile(
        path.join(testDir, 'xrift.json'),
        JSON.stringify(config, null, 2)
      );

      const loaded = await loadProjectConfig(testDir);
      // ignore は SDK が実際に適用する一覧（既定値込み）で埋められる
      expect(loaded).toEqual({
        ...config,
        world: { ...config.world, ignore: DEFAULT_IGNORE_PATTERNS },
      });
    });

    it('ignore の解釈が SDK と一致する', async () => {
      await fs.writeFile(
        path.join(testDir, 'xrift.json'),
        // 文字列以外が混ざっていても、SDK と同じく捨てられる
        JSON.stringify({ world: { distDir: './dist', ignore: ['*.map', null, 42] } })
      );

      const loaded = await loadProjectConfig(testDir);

      expect(loaded.world?.ignore).toEqual([...DEFAULT_IGNORE_PATTERNS, '*.map']);
    });

    it('設定ファイルが存在しない場合はエラー', async () => {
      await expect(loadProjectConfig(testDir)).rejects.toThrow(
        'Project config file not found'
      );
    });

    it('distDir が設定されていない場合はエラー', async () => {
      const invalidConfig = { world: {} };
      await fs.writeFile(
        path.join(testDir, 'xrift.json'),
        JSON.stringify(invalidConfig, null, 2)
      );

      await expect(loadProjectConfig(testDir)).rejects.toThrow(
        'world.distDir is not configured'
      );
    });

    it('world も item も設定されていない場合はエラー', async () => {
      const invalidConfig = {};
      await fs.writeFile(
        path.join(testDir, 'xrift.json'),
        JSON.stringify(invalidConfig, null, 2)
      );

      await expect(loadProjectConfig(testDir)).rejects.toThrow(
        'world or item must be configured'
      );
    });

    it('physics設定を含む設定ファイルを読み込める', async () => {
      const config: XriftConfig = {
        world: {
          distDir: './dist',
          title: 'Test World',
          physics: {
            gravity: -9.81,
            allowInfiniteJump: true,
          },
        },
      };

      await fs.writeFile(
        path.join(testDir, 'xrift.json'),
        JSON.stringify(config, null, 2)
      );

      const loaded = await loadProjectConfig(testDir);
      // ignore は SDK が実際に適用する一覧（既定値込み）で埋められる
      expect(loaded).toEqual({
        ...config,
        world: { ...config.world, ignore: DEFAULT_IGNORE_PATTERNS },
      });
      expect(loaded.world!.physics?.gravity).toBe(-9.81);
      expect(loaded.world!.physics?.allowInfiniteJump).toBe(true);
    });

    it('camera設定を含む設定ファイルを読み込める', async () => {
      const config: XriftConfig = {
        world: {
          distDir: './dist',
          title: 'Test World',
          camera: {
            near: 0.1,
            far: 1000,
          },
        },
      };

      await fs.writeFile(
        path.join(testDir, 'xrift.json'),
        JSON.stringify(config, null, 2)
      );

      const loaded = await loadProjectConfig(testDir);
      // ignore は SDK が実際に適用する一覧（既定値込み）で埋められる
      expect(loaded).toEqual({
        ...config,
        world: { ...config.world, ignore: DEFAULT_IGNORE_PATTERNS },
      });
      expect(loaded.world!.camera?.near).toBe(0.1);
      expect(loaded.world!.camera?.far).toBe(1000);
    });

    it('camera設定が部分的に指定されている場合も読み込める（nearのみ）', async () => {
      const config: XriftConfig = {
        world: {
          distDir: './dist',
          camera: {
            near: 0.05,
          },
        },
      };

      await fs.writeFile(
        path.join(testDir, 'xrift.json'),
        JSON.stringify(config, null, 2)
      );

      const loaded = await loadProjectConfig(testDir);
      expect(loaded.world!.camera?.near).toBe(0.05);
      expect(loaded.world!.camera?.far).toBeUndefined();
    });

    it('camera設定が部分的に指定されている場合も読み込める（farのみ）', async () => {
      const config: XriftConfig = {
        world: {
          distDir: './dist',
          camera: {
            far: 5000,
          },
        },
      };

      await fs.writeFile(
        path.join(testDir, 'xrift.json'),
        JSON.stringify(config, null, 2)
      );

      const loaded = await loadProjectConfig(testDir);
      expect(loaded.world!.camera?.near).toBeUndefined();
      expect(loaded.world!.camera?.far).toBe(5000);
    });

    it('outputBufferType設定を含む設定ファイルを読み込める', async () => {
      const config: XriftConfig = {
        world: {
          distDir: './dist',
          title: 'Test World',
          outputBufferType: 'HalfFloatType',
        },
      };

      await fs.writeFile(
        path.join(testDir, 'xrift.json'),
        JSON.stringify(config, null, 2)
      );

      const loaded = await loadProjectConfig(testDir);
      // ignore は SDK が実際に適用する一覧（既定値込み）で埋められる
      expect(loaded).toEqual({
        ...config,
        world: { ...config.world, ignore: DEFAULT_IGNORE_PATTERNS },
      });
      expect(loaded.world!.outputBufferType).toBe('HalfFloatType');
    });

    it('outputBufferTypeが未指定の場合はundefined', async () => {
      const config: XriftConfig = {
        world: {
          distDir: './dist',
        },
      };

      await fs.writeFile(
        path.join(testDir, 'xrift.json'),
        JSON.stringify(config, null, 2)
      );

      const loaded = await loadProjectConfig(testDir);
      expect(loaded.world!.outputBufferType).toBeUndefined();
    });

    it('renderer設定を含む設定ファイルを読み込める', async () => {
      const config: XriftConfig = {
        world: {
          distDir: './dist',
          title: 'WebGPU World',
          renderer: 'webgpu',
        },
      };

      await fs.writeFile(
        path.join(testDir, 'xrift.json'),
        JSON.stringify(config, null, 2)
      );

      const loaded = await loadProjectConfig(testDir);
      expect(loaded.world!.renderer).toBe('webgpu');
    });

    it('rendererが未指定の場合はundefined', async () => {
      const config: XriftConfig = {
        world: {
          distDir: './dist',
        },
      };

      await fs.writeFile(
        path.join(testDir, 'xrift.json'),
        JSON.stringify(config, null, 2)
      );

      const loaded = await loadProjectConfig(testDir);
      expect(loaded.world!.renderer).toBeUndefined();
    });

    it('itemのsupportedRenderers設定を含む設定ファイルを読み込める', async () => {
      const config: XriftConfig = {
        item: {
          distDir: './dist',
          title: 'Multi-renderer Item',
          supportedRenderers: ['webgl', 'webgpu'],
        },
      };

      await fs.writeFile(
        path.join(testDir, 'xrift.json'),
        JSON.stringify(config, null, 2)
      );

      const loaded = await loadProjectConfig(testDir);
      expect(loaded.item!.supportedRenderers).toEqual(['webgl', 'webgpu']);
    });

    it('itemのsupportedRenderersが未指定の場合はundefined', async () => {
      const config: XriftConfig = {
        item: {
          distDir: './dist',
        },
      };

      await fs.writeFile(
        path.join(testDir, 'xrift.json'),
        JSON.stringify(config, null, 2)
      );

      const loaded = await loadProjectConfig(testDir);
      expect(loaded.item!.supportedRenderers).toBeUndefined();
    });

    it('physics設定が部分的に指定されている場合も読み込める', async () => {
      const config: XriftConfig = {
        world: {
          distDir: './dist',
          physics: {
            gravity: -20,
          },
        },
      };

      await fs.writeFile(
        path.join(testDir, 'xrift.json'),
        JSON.stringify(config, null, 2)
      );

      const loaded = await loadProjectConfig(testDir);
      expect(loaded.world!.physics?.gravity).toBe(-20);
      expect(loaded.world!.physics?.allowInfiniteJump).toBeUndefined();
    });
  });

  describe('loadWorldMetadata と saveWorldMetadata', () => {
    it('ワールドメタデータを保存して読み込める', async () => {
      const metadata: WorldMetadata = {
        id: 'world_123',
        createdAt: '2025-01-15T10:00:00Z',
        lastUploadedAt: '2025-01-15T12:00:00Z',
      };

      await saveWorldMetadata(metadata, testDir);
      const loaded = await loadWorldMetadata(testDir);

      expect(loaded).toEqual(metadata);
    });

    it('メタデータが存在しない場合は null を返す', async () => {
      const loaded = await loadWorldMetadata(testDir);
      expect(loaded).toBeNull();
    });

    it('.xrift ディレクトリが自動作成される', async () => {
      const metadata: WorldMetadata = {
        id: 'world_456',
        createdAt: '2025-01-16T10:00:00Z',
        lastUploadedAt: '2025-01-16T10:00:00Z',
      };

      await saveWorldMetadata(metadata, testDir);

      const metaDir = path.join(testDir, '.xrift');
      const stat = await fs.stat(metaDir);
      expect(stat.isDirectory()).toBe(true);
    });
  });

  describe('scanDirectory', () => {
    it('ディレクトリ内のファイルを再帰的にスキャンできる', async () => {
      // テスト用のファイル構造を作成
      const distDir = path.join(testDir, 'dist');
      await fs.mkdir(distDir, { recursive: true });
      await fs.mkdir(path.join(distDir, 'textures'), { recursive: true });

      await fs.writeFile(path.join(distDir, 'world.glb'), 'test');
      await fs.writeFile(path.join(distDir, 'config.json'), '{}');
      await fs.writeFile(path.join(distDir, 'textures', 'texture1.png'), 'test');

      const files = await scanDirectory(distDir);

      expect(files).toHaveLength(3);
      expect(files).toContain(path.join(distDir, 'world.glb'));
      expect(files).toContain(path.join(distDir, 'config.json'));
      expect(files).toContain(path.join(distDir, 'textures', 'texture1.png'));
    });

    it('ignoreパターンで除外できる', async () => {
      const distDir = path.join(testDir, 'dist-ignore');
      await fs.mkdir(distDir, { recursive: true });

      await fs.writeFile(path.join(distDir, 'world.glb'), 'test');
      await fs.writeFile(path.join(distDir, 'rapier-abc.js'), 'test');

      // テンプレートが生成するのは `**/` 始まりの形（@xrift/sdk 0.1.2 以降で
      // トップレベルのファイルにも当たる）
      const files = await scanDirectory(distDir, ['**/rapier-*.js']);

      expect(files).toEqual([path.join(distDir, 'world.glb')]);
    });

    it('除外判定がアップロード対象の判定と一致する', async () => {
      const distDir = path.join(testDir, 'dist-parity');
      await fs.mkdir(distDir, { recursive: true });

      await fs.writeFile(path.join(distDir, 'world.glb'), 'test');
      await fs.writeFile(path.join(distDir, 'chunk-a.js'), 'test');

      // `?` は minimatch では1文字ワイルドカードだが、実際にアップロードを行う
      // SDK の filterFiles ではリテラル扱い。ここで独自に判定すると
      // 「アップロードされるのにセキュリティチェックを通らない」ファイルが生まれる
      const patterns = ['chunk-?.js'];
      const scanned = await scanDirectory(distDir, patterns);
      const uploaded = filterFiles(
        ['world.glb', 'chunk-a.js'],
        [...DEFAULT_IGNORE_PATTERNS, ...patterns]
      ).map((relativePath: string) => path.join(distDir, relativePath));

      expect(scanned.sort()).toEqual(uploaded.sort());
    });

    it('空のディレクトリの場合は空配列を返す', async () => {
      const emptyDir = path.join(testDir, 'empty');
      await fs.mkdir(emptyDir, { recursive: true });

      const files = await scanDirectory(emptyDir);
      expect(files).toEqual([]);
    });
  });

  describe('validateDistDir', () => {
    it('存在するディレクトリの場合は成功', async () => {
      const distDir = path.join(testDir, 'dist');
      await fs.mkdir(distDir, { recursive: true });

      await expect(validateDistDir(distDir)).resolves.not.toThrow();
    });

    it('存在しないディレクトリの場合はエラー', async () => {
      const nonExistentDir = path.join(testDir, 'does-not-exist');

      await expect(validateDistDir(nonExistentDir)).rejects.toThrow(
        'Dist directory not found'
      );
    });

    it('ファイルの場合はエラー', async () => {
      const filePath = path.join(testDir, 'not-a-directory');
      await fs.writeFile(filePath, 'test');

      await expect(validateDistDir(filePath)).rejects.toThrow(
        'is not a directory'
      );
    });
  });
});
