import { fileURLToPath } from 'node:url';

/**
 * パッケージに同梱した avatar-tools の場所
 *
 * src/lib/avatar/ からも dist/lib/avatar/ からも 3 つ上がパッケージの直下になる。
 * jest（CommonJS で動く）は import.meta を読めないため、テストで差し替えられるようファイルを分けている。
 */
export const TOOLS_SOURCE_DIR = fileURLToPath(new URL('../../../avatar-tools', import.meta.url));
