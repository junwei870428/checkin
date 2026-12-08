import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import type { PasskeyInfo } from '../shared/types';
import { api, ApiError } from './api';

export const passkeySupported = browserSupportsWebAuthn();

const UNSUPPORTED = '這台裝置不支援通行金鑰，需要 Face ID、指紋或 Windows Hello';

const CANCELLED = {
  login: '已取消，或這台裝置上沒有本系統的通行金鑰。請改用密碼登入，登入後可以在右上角的鑰匙圖示新增通行金鑰。',
  register: '已取消新增通行金鑰',
};

const DEVICE_ERRORS: Record<string, string> = {
  InvalidStateError: '這台裝置已經有你的通行金鑰了，不用再新增',
  NotSupportedError: UNSUPPORTED,
  ConstraintError: UNSUPPORTED,
  SecurityError: '目前的網址不能使用通行金鑰，請從系統的正式網址開啟',
};

function deviceError(e: unknown, ceremony: keyof typeof CANCELLED): ApiError {
  const name = e instanceof Error ? e.name : '';
  const cancelled = name === 'NotAllowedError' || name === 'AbortError';
  return new ApiError(0, 'passkey_device', cancelled ? CANCELLED[ceremony] : DEVICE_ERRORS[name] ?? '通行金鑰沒有完成，請再試一次');
}

export async function loginWithPasskey(): Promise<void> {
  const optionsJSON = await api.post<PublicKeyCredentialRequestOptionsJSON>('/auth/passkey/login-options');
  const response = await startAuthentication({ optionsJSON }).catch(e => {
    throw deviceError(e, 'login');
  });
  await api.post('/auth/passkey/login', response);
}

export async function addPasskey(): Promise<PasskeyInfo> {
  const optionsJSON = await api.post<PublicKeyCredentialCreationOptionsJSON>('/auth/passkey/register-options');
  const response = await startRegistration({ optionsJSON }).catch(e => {
    throw deviceError(e, 'register');
  });
  return api.post<PasskeyInfo>('/auth/passkey/register', response);
}
