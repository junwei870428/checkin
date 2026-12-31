// npm run test:desktop 開始前：編譯單機版並啟動，結束後關掉並刪除測試資料庫
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';

export default async function setup(project: TestProject) {
  const manifest = join(project.config.root, 'desktop/Cargo.toml');
  execFileSync('cargo', ['build', '--quiet', '--features', 'parity', '--manifest-path', manifest], { stdio: 'inherit' });
  const dir = mkdtempSync(join(tmpdir(), 'checkin-desktop-'));
  const exe = join(project.config.root, 'desktop/target/debug', process.platform === 'win32' ? 'checkin-desktop.exe' : 'checkin-desktop');
  const server = spawn(exe, { env: { ...process.env, CHECKIN_DB: join(dir, 'main.db'), CHECKIN_PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
  const url = await new Promise<string>((resolve, reject) => {
    server.stdout.once('data', d => resolve(String(d).trim()));
    server.once('error', reject);
    server.once('exit', code => reject(new Error(`單機版啟動失敗（${code}）`)));
  });
  project.provide('desktop', { url, dir });
  return async () => {
    const closed = new Promise(r => server.once('exit', r));
    server.kill();
    await closed;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  };
}
