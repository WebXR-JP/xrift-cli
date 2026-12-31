import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { uploadAvatarFile } from '../api.js';
import { API_BASE_URL } from '../../constants.js';

const UPLOAD_URL = 'https://storage.example.com/put?signature=abc';
const PARAMS = { name: 'My Avatar', fileName: 'a.vrm', data: new Uint8Array([1, 2, 3]) };

const AUTH_HEADERS = { 'Content-Type': 'application/json', Authorization: 'Bearer token' };
const PREPARED = Response.json({ uploadUrl: UPLOAD_URL, avatarId: 'av1', key: 'k' });
const CONFIRMED = Response.json({ avatar: { id: 'av1', name: 'My Avatar', version: 2 } });

describe('avatar/api - uploadAvatarFile', () => {
  const originalFetch = global.fetch;
  const fetchMock = jest.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  /** 呼ばれた順に「METHOD URL」を並べる */
  const calls = () => fetchMock.mock.calls.map(([url, init]) => `${init?.method} ${url}`);

  it('URL の発行 → 送信 → 確定の順に呼び、登録されたアバターを返す', async () => {
    fetchMock
      .mockResolvedValueOnce(PREPARED.clone())
      .mockResolvedValueOnce(new Response())
      .mockResolvedValueOnce(CONFIRMED.clone());

    const avatar = await uploadAvatarFile('token', PARAMS);

    expect(avatar).toMatchObject({ id: 'av1', name: 'My Avatar' });
    expect(fetchMock.mock.calls).toEqual([
      [
        `${API_BASE_URL}/api/avatars/upload-url`,
        { method: 'POST', headers: AUTH_HEADERS, body: expect.any(String) },
      ],
      [
        UPLOAD_URL,
        { method: 'PUT', headers: { 'Content-Type': 'model/gltf-binary' }, body: PARAMS.data },
      ],
      [
        `${API_BASE_URL}/api/avatars/custom`,
        { method: 'POST', headers: AUTH_HEADERS, body: '{"avatarId":"av1"}' },
      ],
    ]);
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toEqual({
      name: 'My Avatar',
      fileSize: 3,
      fileName: 'a.vrm',
      version: 2,
    });
  });

  it('URL の発行に失敗したら、応答の error をそのまま投げて終わる', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: '容量が足りません' }, { status: 400 }));

    await expect(uploadAvatarFile('token', PARAMS)).rejects.toThrow(/^容量が足りません$/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('ファイルの送信に失敗したら、作りかけの登録を消す', async () => {
    fetchMock
      .mockResolvedValueOnce(PREPARED.clone())
      .mockResolvedValueOnce(new Response('<Error/>', { status: 403, statusText: 'Forbidden' }))
      .mockResolvedValueOnce(new Response());

    await expect(uploadAvatarFile('token', PARAMS)).rejects.toThrow(
      'Failed to upload avatar: 403 Forbidden'
    );
    expect(calls()).toEqual([
      `POST ${API_BASE_URL}/api/avatars/upload-url`,
      `PUT ${UPLOAD_URL}`,
      `DELETE ${API_BASE_URL}/api/avatars/av1`,
    ]);
  });

  it('確定に失敗し、登録を消すのにも失敗したら、元のエラーを投げる', async () => {
    fetchMock
      .mockResolvedValueOnce(PREPARED.clone())
      .mockResolvedValueOnce(new Response())
      .mockResolvedValueOnce(Response.json({ error: '確定に失敗' }, { status: 400 }))
      .mockRejectedValueOnce(new TypeError('fetch failed'));

    await expect(uploadAvatarFile('token', PARAMS)).rejects.toThrow(/^確定に失敗$/);
    expect(calls().at(-1)).toBe(`DELETE ${API_BASE_URL}/api/avatars/av1`);
  });

  it('通信できないときは、何に失敗したかを添える', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));

    await expect(uploadAvatarFile('token', PARAMS)).rejects.toThrow(
      'Failed to upload avatar: fetch failed'
    );
  });
});
