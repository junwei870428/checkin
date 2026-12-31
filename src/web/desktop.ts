/** 單機版的畫面（vite build --mode desktop）。線上版建置時是 false，單機版專用的內容會整段拿掉 */
export const DESKTOP = import.meta.env.MODE === 'desktop';
