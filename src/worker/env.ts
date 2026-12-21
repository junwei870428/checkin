import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

export interface Bindings {
  DB: D1Database;
  SESSION_SECRET: string;
  PEPPER: string;
  /** 看板即時通知；測試環境沒有 */
  BOARD_HUB?: DurableObjectNamespace<import('./boardHub').BoardHub>;
}

export type AuthInfo =
  | { t: 'u'; id: string; role: 'admin' | 'organizer'; name: string }
  | { t: 's'; id: string; eventId: string; account: string; holder: string };

export interface Scanner {
  eventId: string;
  account: string;
  holder: string;
  userId: string | null;
  allowEnded: boolean;
}

export interface AppEnv {
  Bindings: Bindings;
  Variables: { auth: AuthInfo; scanner: Scanner };
}

export function apiError(c: Context, status: ContentfulStatusCode, code: string, message: string) {
  return c.json({ error: { code, message } }, status);
}
