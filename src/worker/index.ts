import { Hono } from 'hono';
import { apiError, type AppEnv, type Bindings } from './env';
export { BoardHub } from './boardHub';
import { runRetention } from './retention';
import { auditRoutes } from './routes/audit';
import { authRoutes } from './routes/auth';
import { boardRoutes } from './routes/board';
import { checkinRoutes } from './routes/checkin';
import { employeeRoutes } from './routes/employees';
import { eventRoutes } from './routes/events';
import { passkeyRoutes } from './routes/passkeys';
import { prizeRoutes } from './routes/prizes';
import { reportRoutes } from './routes/reports';
import { staffRoutes } from './routes/staff';
import { userRoutes } from './routes/users';

const app = new Hono<AppEnv>().basePath('/api');

app.use('*', async (c, next) => {
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
    const ct = c.req.header('content-type') ?? '';
    if (!ct.toLowerCase().startsWith('application/json')) return apiError(c, 400, 'bad_content_type', '請以 JSON 格式送出');
  }
  await next();
  // 看板的 WebSocket 連線（101）不能改 header
  if (c.res.status === 101) return;
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'same-origin');
  // 看板圖片自己設定長期快取，其他 API 一律不快取
  if (!c.res.headers.get('Cache-Control')?.includes('immutable')) c.header('Cache-Control', 'no-store');
});

app.route('/', authRoutes);
app.route('/', passkeyRoutes);
app.route('/', employeeRoutes);
app.route('/', userRoutes);
app.route('/', eventRoutes);
app.route('/', prizeRoutes);
app.route('/', boardRoutes);
app.route('/', staffRoutes);
app.route('/', checkinRoutes);
app.route('/', reportRoutes);
app.route('/', auditRoutes);

app.notFound(c => apiError(c, 404, 'not_found', '找不到這個 API'));
app.onError((err, c) => {
  console.error(err);
  return apiError(c, 500, 'internal', '系統發生錯誤，請稍後再試');
});

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Bindings, _ctx: ExecutionContext) {
    await runRetention(env, Date.now());
  },
} satisfies ExportedHandler<Bindings>;
