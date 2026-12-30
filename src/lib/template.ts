import { downloadTemplate as gigetDownload } from 'giget';
import { readFile, writeFile, access, cp, mkdtemp, rm } from 'fs/promises';
import { constants } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawn } from 'child_process';
import ora from 'ora';
import { PROJECT_META_DIR } from './constants.js';

/**
 * ファイルまたはディレクトリが存在するかチェック
 */
async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * GitHubからテンプレートをダウンロードする
 *
 * テンプレートの .xrift には、テンプレート自身をアップロードしたときの ID が入っている。
 * 新しいプロジェクトに残すと upload が「更新」とみなし、テンプレートのワールドを
 * 上書きしようとするので、持ち込まない。
 *
 * 展開先に直接ダウンロードしてから消すと、--here で既存のフォルダに作るときに
 * 利用者自身の .xrift まで失われる。そのため一時フォルダで除いてからコピーする。
 */
export async function downloadTemplate(
  template: string,
  destination: string
): Promise<void> {
  const spinner = ora('Downloading template...').start();
  let tempDir: string | undefined;

  try {
    tempDir = await mkdtemp(join(tmpdir(), 'xrift-template-'));
    // mkdtemp のフォルダは権限が 0700 で、コピー先に引き継がれてしまうため、その下に展開する
    const templateDir = join(tempDir, 'template');

    await gigetDownload(`github:${template}`, { dir: templateDir });
    await rm(join(templateDir, PROJECT_META_DIR), { recursive: true, force: true });
    await cp(templateDir, destination, { recursive: true, verbatimSymlinks: true });

    spinner.succeed('Template downloaded');
  } catch (error) {
    spinner.fail('Failed to download template');
    throw error;
  } finally {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  }
}

/**
 * プロジェクト名をkebab-caseからsnake_caseに変換
 */
function toSnakeCase(str: string): string {
  return str.replace(/-/g, '_');
}

/**
 * ファイル内の文字列を置換する
 */
async function replaceInFile(
  filePath: string,
  replacements: Array<{ from: string | RegExp; to: string }>
): Promise<void> {
  const exists = await pathExists(filePath);
  if (!exists) {
    return;
  }

  let content = await readFile(filePath, 'utf-8');

  for (const { from, to } of replacements) {
    if (typeof from === 'string') {
      content = content.split(from).join(to);
    } else {
      content = content.replace(from, to);
    }
  }

  await writeFile(filePath, content, 'utf-8');
}

/**
 * プロジェクトファイルをカスタマイズする
 */
export async function customizeProject(
  projectName: string,
  projectPath: string,
  worldTitle: string,
  worldDescription: string
): Promise<void> {
  const spinner = ora('Customizing project...').start();

  try {
    const snakeCaseName = toSnakeCase(projectName);

    // package.json を更新
    await replaceInFile(join(projectPath, 'package.json'), [
      { from: '@xrift/test-world', to: `@xrift/${projectName}` },
      { from: '@xrift/world-template', to: `@xrift/${projectName}` },
      { from: '"version": "0.2.1"', to: '"version": "0.1.0"' },
      { from: '"version": "1.0.0"', to: '"version": "0.1.0"' },
    ]);

    // vite.config.ts を更新
    await replaceInFile(join(projectPath, 'vite.config.ts'), [
      { from: 'xrift_test_world', to: `xrift_${snakeCaseName}` },
      { from: 'xrift_world_template', to: `xrift_${snakeCaseName}` },
    ]);

    // index.html を更新（ワールドタイトルを使用、未指定時はプロジェクト名）
    const htmlTitle = worldTitle || projectName;
    await replaceInFile(join(projectPath, 'index.html'), [
      { from: '<title>XRift Test World</title>', to: `<title>${htmlTitle}</title>` },
      { from: '<title>XRift World Template</title>', to: `<title>${htmlTitle}</title>` },
    ]);

    // xrift.json を更新（ワールドタイトル・説明を反映、未入力時は書き込まない）
    const xriftJsonPath = join(projectPath, 'xrift.json');
    if (await pathExists(xriftJsonPath)) {
      const raw = await readFile(xriftJsonPath, 'utf-8');
      const config = JSON.parse(raw);
      if (!config.world) {
        config.world = {};
      }
      if (worldTitle) {
        config.world.title = worldTitle;
      }
      if (worldDescription) {
        config.world.description = worldDescription;
      }
      await writeFile(xriftJsonPath, JSON.stringify(config, null, 2) + '\n', 'utf-8');
    }

    spinner.succeed('Project customized');
  } catch (error) {
    spinner.fail('Failed to customize project');
    throw error;
  }
}

/**
 * アイテムプロジェクトファイルをカスタマイズする
 */
export async function customizeItemProject(
  projectName: string,
  projectPath: string,
  itemTitle: string,
  itemDescription: string
): Promise<void> {
  const spinner = ora('Customizing project...').start();

  try {
    const snakeCaseName = toSnakeCase(projectName);

    // package.json を更新
    await replaceInFile(join(projectPath, 'package.json'), [
      { from: '@xrift/item-template', to: `@xrift/${projectName}` },
      { from: '"version": "0.2.1"', to: '"version": "0.1.0"' },
      { from: '"version": "1.0.0"', to: '"version": "0.1.0"' },
    ]);

    // vite.config.ts を更新
    await replaceInFile(join(projectPath, 'vite.config.ts'), [
      { from: 'xrift_item_template', to: `xrift_${snakeCaseName}` },
    ]);

    // index.html を更新（アイテムタイトルを使用）
    await replaceInFile(join(projectPath, 'index.html'), [
      { from: '<title>xrift-item-template</title>', to: `<title>${itemTitle}</title>` },
    ]);

    // xrift.json を更新（アイテムタイトル・説明を反映）
    const xriftJsonPath = join(projectPath, 'xrift.json');
    if (await pathExists(xriftJsonPath)) {
      const raw = await readFile(xriftJsonPath, 'utf-8');
      const config = JSON.parse(raw);
      if (!config.item) {
        config.item = {};
      }
      config.item.title = itemTitle;
      if (itemDescription) {
        config.item.description = itemDescription;
      }
      await writeFile(xriftJsonPath, JSON.stringify(config, null, 2) + '\n', 'utf-8');
    }

    spinner.succeed('Project customized');
  } catch (error) {
    spinner.fail('Failed to customize project');
    throw error;
  }
}

/**
 * 依存関係をインストールする
 */
export async function installDependencies(projectPath: string): Promise<void> {
  const spinner = ora('Installing dependencies...').start();

  return new Promise((resolve, reject) => {
    const npm = spawn('npm', ['install'], {
      cwd: projectPath,
      stdio: 'pipe',
      shell: true,
    });

    npm.on('close', (code) => {
      if (code === 0) {
        spinner.succeed('Dependencies installed');
        resolve();
      } else {
        spinner.fail('Failed to install dependencies');
        reject(new Error(`npm install exited with code ${code}`));
      }
    });

    npm.on('error', (error) => {
      spinner.fail('Failed to install dependencies');
      reject(error);
    });
  });
}
