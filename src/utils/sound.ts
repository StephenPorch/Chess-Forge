// Lightweight procedural Web Audio synthesizer for crisp chess board tactile feedback

type SoundKind = 'move' | 'capture' | 'check' | 'castle' | 'promote' | 'illegal' | 'success' | 'blunder';

let audioCtx: AudioContext | null = null;
let audioBlocked = false;

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined' || audioBlocked) return null;
  if (audioCtx && audioCtx.state === 'closed') {
    audioCtx = null;
  }
  if (!audioCtx) {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      audioCtx = new Ctor();
    } catch {
      audioBlocked = true;
      return null;
    }
  }
  return audioCtx;
}

function playTone(
  ctx: AudioContext,
  freq: number,
  endFreq: number,
  duration: number,
  gainVal: number,
  type: OscillatorType = 'triangle',
  delay = 0
) {
  try {
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(gainVal, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.onended = () => {
      try {
        osc.disconnect();
        gain.disconnect();
      } catch {
        // already disconnected
      }
    };
    osc.start(now);
    osc.stop(now + duration + 0.01);
  } catch {
    // Ignore transient Web Audio scheduling errors
  }
}

function triggerSound(ctx: AudioContext, kind: SoundKind): void {
  switch (kind) {
    case 'move':
      playTone(ctx, 210, 115, 0.065, 0.16, 'triangle');
      break;
    case 'capture':
      playTone(ctx, 320, 95, 0.09, 0.22, 'sawtooth');
      playTone(ctx, 180, 75, 0.07, 0.18, 'triangle', 0.015);
      break;
    case 'castle':
      playTone(ctx, 210, 120, 0.06, 0.15, 'triangle', 0);
      playTone(ctx, 250, 130, 0.065, 0.16, 'triangle', 0.075);
      break;
    case 'check':
      playTone(ctx, 540, 420, 0.11, 0.16, 'sine');
      playTone(ctx, 720, 540, 0.12, 0.12, 'triangle', 0.04);
      break;
    case 'promote':
      playTone(ctx, 440, 660, 0.1, 0.14, 'triangle', 0);
      playTone(ctx, 660, 880, 0.14, 0.14, 'sine', 0.08);
      break;
    case 'success':
      playTone(ctx, 523, 659, 0.1, 0.13, 'sine', 0);
      playTone(ctx, 659, 784, 0.16, 0.14, 'sine', 0.09);
      break;
    case 'blunder':
    case 'illegal':
      playTone(ctx, 195, 130, 0.14, 0.15, 'sawtooth');
      break;
  }
}

export function playChessSound(kind: SoundKind, enabled = true): void {
  if (!enabled) return;
  const ctx = getCtx();
  if (!ctx) return;

  if (ctx.state === 'running') {
    triggerSound(ctx, kind);
    return;
  }

  if (ctx.state === 'suspended') {
    const requestedAt = Date.now();
    ctx
      .resume()
      .then(() => {
        // Avoid delayed audio bursts if autoplay remained blocked until a later click
        if (ctx.state === 'running' && Date.now() - requestedAt < 250) {
          triggerSound(ctx, kind);
        }
      })
      .catch(() => {
        // Autoplay policy blocked resume — fail silently
      });
  }
}

export function disposeAudioContext(): void {
  if (audioCtx && audioCtx.state !== 'closed') {
    audioCtx.close().catch(() => {});
  }
  audioCtx = null;
}
