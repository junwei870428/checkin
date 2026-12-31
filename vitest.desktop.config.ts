// 用線上版的路由測試檢查單機版：呼叫改送到 Rust 程式，確認兩版的規則與訊息相同
import { mergeConfig } from 'vitest/config';
import base from './vite.config.ts';

export default mergeConfig(base, {
  test: {
    globalSetup: ['tests/helpers/desktop-server.ts'],
    setupFiles: ['tests/helpers/desktop-skip.ts'],
  },
});
