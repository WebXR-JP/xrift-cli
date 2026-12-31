import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { putFile, uploadAvatarFile } from '../api.js';
import { API_BASE_URL } from '../../constants.js';

const PARAMS = { name: 'My Avatar', fileName: 'a.vrm', data: new Uint8Array([1, 2, 3]) };

const AUTH_HEADERS = { 'Content-Type': 'application/json', Authorization: 'Bearer token' };
const CONFIRMED = Response.json({ avatar: { id: 'av1', name: 'My Avatar', version: 2 } });

/** ファイルの送り先になるサーバー */
let server: http.Server;
let origin: string;
/** サーバーに届いたリクエスト（「METHOD PATH」・ヘッダー・本文） */
let received: { request: string; headers: http.IncomingHttpHeaders; body: Buffer }[];
let respond: (res: http.ServerResponse) => void;

beforeEach(async () => {
  received = [];
  respond = (res) => res.end();
  server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({
      request: `${req.method} ${req.url}`,
      headers: req.headers,
      body: Buffer.concat(chunks),
    });
    respond(res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

describe('avatar/api - putFile', () => {
  it('署名の付いた URL に、種類と大きさを添えて中身を送る', async () => {
    const data = new Uint8Array(3 * 1024 * 1024).fill(7);

    await putFile(`${origin}/put?signature=a%2Fb`, data);

    expect(received).toHaveLength(1);
    expect(received[0].request).toBe('PUT /put?signature=a%2Fb');
    expect(received[0].headers).toMatchObject({
      'content-type': 'model/gltf-binary',
      'content-length': String(data.byteLength),
    });
    expect(received[0].headers['transfer-encoding']).toBeUndefined();
    expect(received[0].body.equals(data)).toBe(true);
  });

  it('断られたら、応答の状態を理由にする', async () => {
    respond = (res) => res.writeHead(403).end('<Error/>');
    await expect(putFile(origin, PARAMS.data)).rejects.toThrow(
      /^Failed to upload avatar: 403 Forbidden$/
    );
  });

  // localhost は接続先の候補が複数あり、エラーの形が変わることがある
  it.each(['127.0.0.1', 'localhost'])('%s に接続できなければ、その理由を出す', async (host) => {
    const { port } = server.address() as AddressInfo;
    await new Promise((resolve) => server.close(resolve));

    await expect(putFile(`http://${host}:${port}/`, PARAMS.data)).rejects.toThrow(
      /^Failed to upload avatar: .*ECONNREFUSED/
    );
  });

  it('応答が無いまま止まったら、時間切れにする', async () => {
    respond = () => undefined;
    await expect(putFile(origin, PARAMS.data, 100)).rejects.toThrow(
      /^Failed to upload avatar: No progress for 0.1 seconds$/
    );
  });
});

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

  /** URL の発行の応答 */
  const prepared = () =>
    Response.json({ uploadUrl: `${origin}/put?signature=abc`, avatarId: 'av1', key: 'k' });

  /** API が呼ばれた順に「METHOD URL」を並べる */
  const calls = () => fetchMock.mock.calls.map(([url, init]) => `${init?.method} ${url}`);

  it('URL の発行 → 送信 → 確定の順に呼び、登録されたアバターを返す', async () => {
    fetchMock.mockResolvedValueOnce(prepared()).mockResolvedValueOnce(CONFIRMED.clone());
    let apiCallsBeforePut = 0;
    respond = (res) => {
      apiCallsBeforePut = fetchMock.mock.calls.length;
      res.end();
    };

    const avatar = await uploadAvatarFile('token', PARAMS);

    expect(avatar).toMatchObject({ id: 'av1', name: 'My Avatar' });
    expect(fetchMock.mock.calls).toEqual([
      [
        `${API_BASE_URL}/api/avatars/upload-url`,
        { method: 'POST', headers: AUTH_HEADERS, body: expect.any(String) },
      ],
      [
        `${API_BASE_URL}/api/avatars/custom`,
        { method: 'POST', headers: AUTH_HEADERS, body: '{"avatarId":"av1"}' },
      ],
    ]);
    expect(apiCallsBeforePut).toBe(1);
    expect(received.map(({ request }) => request)).toEqual(['PUT /put?signature=abc']);
    expect([...received[0].body]).toEqual([1, 2, 3]);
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
    fetchMock.mockResolvedValueOnce(prepared()).mockResolvedValueOnce(new Response());
    respond = (res) => res.writeHead(403).end('<Error/>');

    await expect(uploadAvatarFile('token', PARAMS)).rejects.toThrow(
      'Failed to upload avatar: 403 Forbidden'
    );
    expect(calls()).toEqual([
      `POST ${API_BASE_URL}/api/avatars/upload-url`,
      `DELETE ${API_BASE_URL}/api/avatars/av1`,
    ]);
  });

  it('確定に失敗し、登録を消すのにも失敗したら、元のエラーを投げる', async () => {
    fetchMock
      .mockResolvedValueOnce(prepared())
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
