import { DurableObject } from 'cloudflare:workers';
import type { Context } from 'hono';
import type { AppEnv, Bindings } from './env';

/**
 * 每場活動一個：開著的看板用 WebSocket 連進來，得獎資料一有變動就通知它們馬上重新讀取。
 * 用 hibernation API，沒有訊息時不佔執行時間；ping 由執行環境自動回 pong，不會喚醒。
 */
export class BoardHub extends DurableObject<Bindings> {
  constructor(ctx: DurableObjectState, env: Bindings) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(req: Request): Promise<Response> {
    if (req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('需要 WebSocket', { status: 426 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server!);
    return new Response(null, { status: 101, webSocket: client });
  }

  async changed(): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send('changed');
      } catch {
        // 已經斷線的連線會由 webSocketClose 收掉
      }
    }
  }

  async webSocketMessage(): Promise<void> {}

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code === 1005 ? 1000 : code, 'bye');
    } catch {
      // 已經關閉
    }
  }
}

/** 通知這場活動開著的看板重新讀取；沒有設定（例如測試）就略過，看板仍會定時檢查 */
export function notifyBoard(c: Context<AppEnv>, eventId: string) {
  const ns = c.env.BOARD_HUB;
  if (!ns) return;
  c.executionCtx.waitUntil(ns.get(ns.idFromName(eventId)).changed().catch(e => console.error('board notify', e)));
}
