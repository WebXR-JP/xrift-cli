import { API_BASE_URL } from '../constants.js';

// 最適化済みのファイルであることを示す
const OPTIMIZED_VERSION = 2;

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
    await send(uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'model/gltf-binary' },
      body: data,
    });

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
