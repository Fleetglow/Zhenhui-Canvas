// 音效参数来自用户提供的 sfx.js：drag 为低通正弦，toss 为带通白噪声。
import { readSetting } from './settingsStore.js';

let context;
let noiseBuffer;

function play(synthesize) {
  if (typeof window === 'undefined' || readSetting('muteFeedback')) return;
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  if (!AudioContext) return;

  try {
    context ??= new AudioContext();
    if (context.state !== 'running') void context.resume().catch(() => {});
    synthesize(context, context.currentTime);
  } catch {
    // 音频不可用时不影响原本的点击操作。
  }
}

export function playDrag() {
  play((ac, now) => {
    const tone = ac.createOscillator();
    tone.type = 'sine';
    tone.frequency.setValueAtTime(174, now);
    tone.frequency.exponentialRampToValueAtTime(155, now + 0.25);

    const filter = ac.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 640;

    const volume = ac.createGain();
    volume.gain.setValueAtTime(0.0001, now);
    volume.gain.exponentialRampToValueAtTime(0.068, now + 0.028);
    volume.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);

    tone.connect(filter).connect(volume).connect(ac.destination);
    tone.start(now);
    tone.stop(now + 0.27);
  });
}

export function playToss() {
  play((ac, now) => {
    if (!noiseBuffer) {
      noiseBuffer = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
      const samples = noiseBuffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    }
    const source = ac.createBufferSource();
    source.buffer = noiseBuffer;
    source.loop = true;

    const filter = ac.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 0.8;
    filter.frequency.setValueAtTime(1100, now);
    filter.frequency.exponentialRampToValueAtTime(520, now + 0.17);

    const volume = ac.createGain();
    volume.gain.setValueAtTime(0.0001, now);
    volume.gain.linearRampToValueAtTime(0.09, now + 0.04);
    volume.gain.exponentialRampToValueAtTime(0.0001, now + 0.17);

    source.connect(filter).connect(volume).connect(ac.destination);
    source.start(now, Math.random() * 1.5);
    source.stop(now + 0.19);
  });
}
