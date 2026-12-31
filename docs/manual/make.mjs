// 產生使用說明書 PDF：重建本機示範資料庫 → 啟動 wrangler dev → 截圖 → 排版輸出。
// 用法：npm run manual                      完整重跑（約 5 分鐘）
//       npm run manual -- --skip-capture    只改文字時沿用上次的截圖
//       npm run manual -- --out=<pdf 路徑>
// 需要：Windows 上的 Edge 或 Chrome、Rust（單機版截圖）、Excel（紙本簽到表轉圖）、可連網（字型與 pdf.js）、專案根目錄的 .dev.vars。
import { execSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, renderPdfPage } from './build.mjs';
import { capture, captureDesktop } from './capture.mjs';
import { META } from './content.mjs';

const args = Object.fromEntries(process.argv.slice(2).map(a => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.join('=') || true]; }));
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const WORK = resolve(HERE, '.work');
const SHOTS = resolve(WORK, 'shots');
const STATE = resolve(WORK, 'state');
const PORT = 8861;
const OUT = resolve(args.out && args.out !== true ? args.out : resolve(WORK, `${META.title}_${META.subtitle}_${META.version}.pdf`));

const sh = cmd => execSync(cmd, { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, CI: '1' } }).toString();

async function startServer() {
  const log = resolve(WORK, 'dev.log');
  const p = spawn(`npx wrangler dev --port ${PORT} --persist-to "${STATE}" --infer-origin-from-routes=false`, {
    cwd: ROOT, shell: true, env: { ...process.env, CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  const ready = new Promise((ok, fail) => {
    const t = setTimeout(() => fail(new Error(`wrangler dev 沒有在 120 秒內啟動，請看 ${log}`)), 120_000);
    const on = d => { out += d; if (/Ready on/.test(out)) { clearTimeout(t); ok(); } };
    p.stdout.on('data', on);
    p.stderr.on('data', on);
    p.on('exit', code => fail(new Error(`wrangler dev 結束（${code}）：\n${out.slice(-2000)}`)));
  });
  try {
    await ready;
  } finally {
    writeFileSync(log, out);
  }
  return () => {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore' });
    else p.kill();
  };
}

/** 測試用的編譯選項不開視窗，只提供網頁，可以用瀏覽器截圖 */
async function shootDesktop() {
  sh('npx vite build --mode desktop --outDir dist/desktop');
  sh('cargo build --quiet --features parity --manifest-path desktop/Cargo.toml');
  const p = spawn(resolve(ROOT, 'desktop/target/debug/checkin-desktop.exe'), {
    env: { ...process.env, CHECKIN_DB: resolve(STATE, 'desktop.db'), CHECKIN_PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    const base = await new Promise((ok, fail) => { p.stdout.once('data', d => ok(String(d).trim())); p.once('exit', code => fail(new Error(`單機版啟動失敗（${code}）`))); });
    await captureDesktop({ base, out: SHOTS });
  } finally {
    p.kill();
  }
}

function excelToPdf(xlsx, pdf) {
  const ps = `$xl = New-Object -ComObject Excel.Application; $xl.Visible = $false; $xl.DisplayAlerts = $false
try { $wb = $xl.Workbooks.Open('${xlsx}', 0, $true); $wb.ExportAsFixedFormat(0, '${pdf}'); $wb.Close($false) } finally { $xl.Quit() }`;
  const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' });
  if (r.status !== 0 || !existsSync(pdf)) throw new Error(`紙本簽到表轉 PDF 失敗（需要 Excel）：${r.stderr}`);
}

if (!existsSync(resolve(ROOT, '.dev.vars'))) throw new Error('找不到 .dev.vars（需要 PEPPER 與 SESSION_SECRET）');
mkdirSync(WORK, { recursive: true });

if (!args['skip-capture']) {
  rmSync(STATE, { recursive: true, force: true });
  rmSync(SHOTS, { recursive: true, force: true });
  console.log('重建示範資料庫…');
  sh(`npx wrangler d1 migrations apply checkin-db --local --persist-to "${STATE}"`);
  sh(`npx wrangler d1 execute checkin-db --local --persist-to "${STATE}" --file "${resolve(HERE, 'seed.sql')}"`);
  const admin = spawnSync(process.execPath, ['--experimental-strip-types', 'scripts/create-admin.ts', 'manual-admin', '系統管理員'], { cwd: ROOT, encoding: 'utf8' });
  const pass = admin.stderr.match(/密碼（只顯示這一次）：(\S+)/)?.[1];
  if (!pass) throw new Error(`建立示範管理員失敗：${admin.stderr}`);
  writeFileSync(resolve(WORK, 'admin.sql'), admin.stdout);
  sh(`npx wrangler d1 execute checkin-db --local --persist-to "${STATE}" --file "${resolve(WORK, 'admin.sql')}"`);
  console.log('建置前端…');
  sh('npx vite build');
  console.log('啟動本機伺服器…');
  const stop = await startServer();
  try {
    await capture({ base: `http://localhost:${PORT}`, out: SHOTS, user: 'manual-admin', pass });
  } finally {
    stop();
  }
  console.log('截單機版畫面…');
  await shootDesktop();
  excelToPdf(resolve(SHOTS, 'paper.xlsx'), resolve(SHOTS, 'paper.pdf'));
  await renderPdfPage(resolve(SHOTS, 'paper.pdf'), 1, resolve(SHOTS, 'paper-1.png'));
}

const build_ = sh('git rev-parse --short HEAD').trim();
await build({ shots: SHOTS, out: OUT, build: `main ${build_}` });
console.log(`輸出：${OUT}`);
