// 啟動瀏覽器：依序試 Edge、Chrome（Edge 有更新還沒套用時會啟動失敗）。可用環境變數 MANUAL_BROWSER 指定 channel。
import { chromium } from 'playwright-core';

const CHANNELS = process.env.MANUAL_BROWSER ? [process.env.MANUAL_BROWSER] : ['msedge', 'chrome'];

export async function launch(args = []) {
  let last;
  for (const channel of CHANNELS) {
    try {
      return await chromium.launch({ channel, headless: true, args });
    } catch (e) {
      last = e;
    }
  }
  throw new Error(`找不到可用的瀏覽器（試過 ${CHANNELS.join('、')}）：${last?.message?.split('\n')[0]}`);
}
