import type { ScanStatus } from './scanRecord';

type Feedback = ScanStatus | 'full';

const SOUNDS: Record<Feedback, Array<[number, number, number]>> = {
  ok: [[880, 0.15, 0]],
  dup: [[660, 0.12, 0], [660, 0.12, 0.2]],
  error: [[220, 0.5, 0]],
  queued: [[880, 0.15, 0]],
  full: [[330, 0.15, 0], [330, 0.15, 0.22], [330, 0.15, 0.44]],
};
const VIB: Record<Feedback, number[]> = { ok: [80], dup: [80, 80, 80], error: [300], queued: [80], full: [150, 80, 150, 80, 150] };

let actx: AudioContext | null = null;

function audio(): AudioContext {
  if (!actx) {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    actx = new Ctor();
  }
  if (actx.state !== 'running') actx.resume().catch(() => {});
  return actx;
}

export function primeAudio() {
  try {
    audio();
  } catch {
  }
}

export function feedback(status: Feedback) {
  try {
    const a = audio();
    const t0 = a.currentTime;
    for (const [f, d, at] of SOUNDS[status]) {
      const o = a.createOscillator();
      const g = a.createGain();
      o.type = 'sine';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + at);
      g.gain.exponentialRampToValueAtTime(0.3, t0 + at + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + d);
      o.connect(g);
      g.connect(a.destination);
      o.start(t0 + at);
      o.stop(t0 + at + d + 0.02);
    }
  } catch {
  }
  try {
    if (typeof navigator.vibrate === 'function') navigator.vibrate(VIB[status]);
  } catch {
  }
}
