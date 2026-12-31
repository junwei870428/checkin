import '@fontsource/noto-sans-tc/400.css';
import '@fontsource/noto-sans-tc/500.css';
import '@fontsource/noto-sans-tc/700.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { DESKTOP } from './desktop';

// 單機版不快取：更新程式後要馬上看到新畫面
if (import.meta.env.PROD && !DESKTOP && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
    void navigator.serviceWorker.ready.then(reg => {
      const urls = performance.getEntriesByType('resource').map(r => r.name).filter(u => u.startsWith(`${location.origin}/assets/`));
      reg.active?.postMessage({ type: 'cache-assets', urls });
    });
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
