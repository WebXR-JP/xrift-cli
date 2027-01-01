import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';

jest.mock('chalk', () => ({ __esModule: true, default: { blue: String, green: String } }));
jest.mock('ora', () => {
  const spinner = { start: () => spinner, succeed: jest.fn(), fail: jest.fn() };
  return { __esModule: true, default: () => spinner };
});
jest.mock('../../api.js', () => ({ getVerifiedToken: jest.fn() }));
jest.mock('../api.js', () => ({ uploadAvatarFile: jest.fn() }));
jest.mock('../file.js', () => ({
  ...jest.requireActual<typeof import('../file.js')>('../file.js'),
  validateVrmFile: jest.fn(),
}));
jest.mock('../tools.js', () => ({
  isAvatarToolsInstalled: jest.fn(),
  installAvatarTools: jest.fn(),
  optimizeAvatar: jest.fn(),
}));

import { getVerifiedToken } from '../../api.js';
import { uploadAvatarFile } from '../api.js';
import { validateVrmFile } from '../file.js';
import { installAvatarTools, isAvatarToolsInstalled, optimizeAvatar } from '../tools.js';
import { uploadAvatar } from '../upload.js';

describe('avatar/upload - uploadAvatar', () => {
  const data = new Uint8Array([1, 2, 3]);
  const steps: string[] = [];

  /** 呼ばれた順を記録しながら、決めた値を返す */
  function record<T>(step: string, result: T) {
    return async () => {
      steps.push(step);
      return result;
    };
  }

  beforeEach(() => {
    steps.length = 0;
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.mocked(validateVrmFile).mockImplementation(record('validate', 10));
    jest.mocked(getVerifiedToken).mockImplementation(record('login', 'token'));
    jest.mocked(isAvatarToolsInstalled).mockResolvedValue(false);
    jest.mocked(installAvatarTools).mockImplementation(record('install', undefined));
    jest.mocked(optimizeAvatar).mockImplementation(record('optimize', data));
    jest
      .mocked(uploadAvatarFile)
      .mockReset()
      .mockImplementation(record('upload', { id: 'av1', name: 'a' }));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('検証 → ログイン確認 → ツールの導入 → 最適化 → アップロードの順に進む', async () => {
    await uploadAvatar('/tmp/a.vrm.glb');

    expect(steps).toEqual(['validate', 'login', 'install', 'optimize', 'upload']);
    expect(uploadAvatarFile).toHaveBeenCalledWith('token', { name: 'a', fileName: 'a.vrm', data });
    expect(console.log).toHaveBeenLastCalledWith(expect.stringContaining('/settings/avatar/av1'));
  });

  it('ツールが導入済みなら導入を飛ばす', async () => {
    jest.mocked(isAvatarToolsInstalled).mockResolvedValue(true);
    await uploadAvatar('/tmp/a.vrm', 'My Avatar');
    expect(steps).toEqual(['validate', 'login', 'optimize', 'upload']);
  });

  it('ログインしていなければ、導入と最適化の前に止まる。理由は表示せずに投げる', async () => {
    jest.mocked(getVerifiedToken).mockRejectedValue(new Error('Login required'));

    await expect(uploadAvatar('/tmp/a.vrm')).rejects.toThrow('Login required');
    expect(steps).toEqual(['validate']);
    expect(console.error).not.toHaveBeenCalled();
  });
});
