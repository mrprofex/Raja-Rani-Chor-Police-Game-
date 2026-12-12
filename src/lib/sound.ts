export type SoundEffect =
  | 'cardSelect'
  | 'cardShuffle'
  | 'tick'
  | 'tickWarning'
  | 'cardFlip'
  | 'rajaReveal'
  | 'policeReveal'
  | 'correctGuess'
  | 'wrongGuess'
  | 'scoreGain'
  | 'roundComplete'
  | 'winner';

class RoyalSoundEngine {
  private ctx: AudioContext | null = null;
  private enabled = true;
  private volume = 0.65;

  private ensureContext(): AudioContext | null {
    if (!this.enabled) return null;
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  unlock() {
    this.ensureContext();
  }

  configure(enabled: boolean, volume: number) {
    this.enabled = enabled;
    this.volume = Math.min(1, Math.max(0, volume));
  }

  private playTone(
    freq: number,
    duration: number,
    type: OscillatorType = 'triangle',
    gainLevel = 0.25,
    delay = 0,
    endFreq?: number
  ) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + duration);
    }
    const peak = Math.max(0.001, gainLevel * this.volume);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(peak, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  play(effect: SoundEffect) {
    if (!this.enabled || this.volume <= 0.01) return;
    switch (effect) {
      case 'cardSelect':
        this.playTone(520, 0.09, 'triangle', 0.22, 0, 760);
        this.playTone(780, 0.12, 'sine', 0.12, 0.04);
        break;
      case 'cardShuffle':
        for (let i = 0; i < 4; i++) {
          this.playTone(260 + i * 75, 0.06, 'sawtooth', 0.06, i * 0.055, 190);
        }
        break;
      case 'tick':
        this.playTone(880, 0.045, 'sine', 0.09, 0, 620);
        break;
      case 'tickWarning':
        this.playTone(980, 0.08, 'square', 0.1, 0, 820);
        this.playTone(1175, 0.08, 'triangle', 0.1, 0.09);
        break;
      case 'cardFlip':
        this.playTone(300, 0.07, 'sine', 0.16, 0, 680);
        this.playTone(680, 0.11, 'triangle', 0.1, 0.05, 420);
        break;
      case 'rajaReveal':
        // Regal golden brass triad fanfare
        this.playTone(392, 0.28, 'triangle', 0.2, 0);
        this.playTone(493.88, 0.28, 'triangle', 0.2, 0.12);
        this.playTone(587.33, 0.36, 'triangle', 0.24, 0.24);
        this.playTone(783.99, 0.55, 'sine', 0.22, 0.36);
        break;
      case 'policeReveal':
        this.playTone(523.25, 0.18, 'triangle', 0.2, 0);
        this.playTone(698.46, 0.22, 'triangle', 0.22, 0.14);
        this.playTone(523.25, 0.18, 'sine', 0.16, 0.3);
        break;
      case 'correctGuess':
        // Celebratory rising chord
        this.playTone(523.25, 0.24, 'triangle', 0.22, 0);
        this.playTone(659.25, 0.24, 'triangle', 0.22, 0.09);
        this.playTone(783.99, 0.32, 'triangle', 0.24, 0.18);
        this.playTone(1046.5, 0.55, 'sine', 0.24, 0.27);
        break;
      case 'wrongGuess':
        // Dramatic descending sting
        this.playTone(311.13, 0.26, 'sawtooth', 0.12, 0, 277.18);
        this.playTone(233.08, 0.42, 'sawtooth', 0.14, 0.18, 174.61);
        break;
      case 'scoreGain':
        this.playTone(659.25, 0.12, 'sine', 0.16, 0);
        this.playTone(880, 0.16, 'sine', 0.18, 0.07);
        this.playTone(1174.66, 0.24, 'triangle', 0.14, 0.14);
        break;
      case 'roundComplete':
        this.playTone(440, 0.16, 'triangle', 0.15, 0);
        this.playTone(554.37, 0.16, 'triangle', 0.15, 0.1);
        this.playTone(659.25, 0.28, 'sine', 0.18, 0.2);
        break;
      case 'winner':
        [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5].forEach((note, i) => {
          this.playTone(note, i === 5 ? 0.7 : 0.2, 'triangle', 0.2, i * 0.12);
        });
        break;
    }
  }
}

export const soundEngine = new RoyalSoundEngine();
