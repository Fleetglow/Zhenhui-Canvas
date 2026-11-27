// 由用户提供的 drag-sfx.js 改编：低通正弦，174 Hz → 155 Hz，起音 28 ms。
let context;

export function playClickSound() {
  if (typeof window === 'undefined') return;
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  if (!AudioContext) return;

  try {
    context ??= new AudioContext();
    if (context.state !== 'running') void context.resume().catch(() => {});
    const now = context.currentTime;

    const tone = context.createOscillator();
    tone.type = 'sine';
    tone.frequency.setValueAtTime(174, now);
    tone.frequency.exponentialRampToValueAtTime(155, now + 0.25);

    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 640;

    const volume = context.createGain();
    volume.gain.setValueAtTime(0.0001, now);
    volume.gain.exponentialRampToValueAtTime(0.068, now + 0.028);
    volume.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);

    tone.connect(filter).connect(volume).connect(context.destination);
    tone.start(now);
    tone.stop(now + 0.27);
  } catch {
    // 音频不可用时不影响原本的点击操作。
  }
}
