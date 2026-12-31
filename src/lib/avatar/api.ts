import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import { API_BASE_URL } from '../constants.js';

// 最適化済みのファイルであることを示す
const OPTIMIZED_VERSION = 2;

// 送信が進まなくなってから諦めるまでの時間
const IDLE_TIMEOUT = 2 * 60 * 1000;
const CHUNK_SIZE = 64 * 1024;

export interface UploadedAvatar {
  id: string;
  name: string;
}

interface AvatarUploadParams {
  name: string;
  fileName: string;
  data: Uint8Array<ArrayBuffer>;
}

/**
 * アバターを新規登録する
 *
 * アップロード URL の発行 → ファイルの送信 → 登録の確定、の順に行う。
 */
export async function uploadAvatarFile(
  token: string,
  { name, fileName, data }: AvatarUploadParams
): Promise<UploadedAvatar> {
  const response = await requestApi(token, 'POST', '/api/avatars/upload-url', {
    name,
    fileSize: data.byteLength,
    fileName,
    version: OPTIMIZED_VERSION,
  });
  const { uploadUrl, avatarId } = (await response.json()) as {
    uploadUrl: string;
    avatarId: string;
  };

  try {
    await putFile(uploadUrl, data);

    const confirmed = await requestApi(token, 'POST', '/api/avatars/custom', { avatarId });
    const { avatar } = (await confirmed.json()) as { avatar: UploadedAvatar };
    return avatar;
  } catch (error) {
    // 作りかけの登録が一覧に残らないように消す。消せなくても元のエラーを優先する
    await requestApi(token, 'DELETE', `/api/avatars/${avatarId}`).catch(() => undefined);
    throw error;
  }
}

/**
 * ファイルをアップロード URL に送る
 *
 * fetch は応答を待つ上限（300 秒）に送信中の時間も含めるため、遅い回線では必ず失敗する。
 * こちらは全体の時間に上限を設けず、送信が進まなくなったときだけ諦める。
 */
export function putFile(
  url: string,
  data: Uint8Array,
  idleTimeout: number = IDLE_TIMEOUT
): Promise<void> {
  return new Promise((resolve, reject) => {
    const fail = (reason: string) => reject(new Error(`Failed to upload avatar: ${reason}`));

    const { request } = url.startsWith('https:') ? https : http;
    const req = request(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'model/gltf-binary', 'Content-Length': data.byteLength },
      timeout: idleTimeout,
    });

    req.on('response', (res) => {
      const { statusCode = 0, statusMessage } = res;
      if (statusCode >= 200 && statusCode < 300) {
        res.resume();
        return resolve();
      }
      fail(`${statusCode} ${statusMessage}`);
      // 途中で断られたとき、残りを送り続けない
      req.destroy();
    });
    req.on('timeout', () => {
      req.destroy(new Error(`No progress for ${idleTimeout / 1000} seconds`));
    });
    // 接続先の候補が複数あると message が空になる
    req.on('error', (error: NodeJS.ErrnoException) => fail(error.message || `${error.code}`));

    // 1 回で書き込むと、https では送信中でも「進んでいない」と数えられるため、小分けにする
    Readable.from(splitChunks(data)).pipe(req);
  });
}

/**
 * データを CHUNK_SIZE ごとに分ける（コピーはしない）
 */
function* splitChunks(data: Uint8Array): Generator<Uint8Array> {
  for (let start = 0; start < data.byteLength; start += CHUNK_SIZE) {
    yield data.subarray(start, start + CHUNK_SIZE);
  }
}

/**
 * 認証付きで XRift の API を呼ぶ
 */
function requestApi(
  token: string,
  method: string,
  path: string,
  body?: Record<string, unknown>
): Promise<Response> {
  return send(`${API_BASE_URL}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: body && JSON.stringify(body),
  });
}

/**
 * リクエストを送る。失敗したら、応答本文の error（容量不足などの理由）をそのまま投げる
 */
async function send(url: string, init: RequestInit): Promise<Response> {
  const response = await fetch(url, init).catch((error: Error) => {
    throw new Error(`Failed to upload avatar: ${error.message}`);
  });

  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(
      data?.error || `Failed to upload avatar: ${response.status} ${response.statusText}`
    );
  }

  return response;
}
