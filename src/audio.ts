export class ProceduralAudio {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private masterGain: GainNode | null = null;
  private rushSource: AudioBufferSourceNode | null = null;
  private rushFilter: BiquadFilterNode | null = null;
  private rushGain: GainNode | null = null;
  private unlocked = false;
  private muted = false;

  public get isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 1, this.ctx.currentTime, 0.03);
    }
  }

  public toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  public unlock(): void {
    if (this.unlocked) {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx =
      typeof window !== 'undefined'
        ? window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext
        : undefined;
    if (!AudioCtx) return;

    try {
      this.ctx = new AudioCtx();
      this.unlocked = true;

      // Generate 2-second looping white noise buffer
      const sampleRate = this.ctx.sampleRate;
      const length = sampleRate * 2;
      this.noiseBuffer = this.ctx.createBuffer(1, length, sampleRate);
      const data = this.noiseBuffer.getChannelData(0);
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 1;
      this.masterGain.connect(this.ctx.destination);

      // Continuous rushing water bed
      this.rushSource = this.ctx.createBufferSource();
      this.rushSource.buffer = this.noiseBuffer;
      this.rushSource.loop = true;

      this.rushFilter = this.ctx.createBiquadFilter();
      this.rushFilter.type = 'bandpass';
      this.rushFilter.frequency.value = 520;
      this.rushFilter.Q.value = 1.25;

      this.rushGain = this.ctx.createGain();
      this.rushGain.gain.value = 0.0;

      this.rushSource.connect(this.rushFilter);
      this.rushFilter.connect(this.rushGain);
      this.rushGain.connect(this.masterGain);
      this.rushSource.start();
    } catch {
      this.ctx = null;
    }
  }

  public update(
    speed: number,
    angularVel: number,
    grounded: boolean,
    playing: boolean
  ): void {
    if (!this.ctx || !this.rushFilter || !this.rushGain) return;
    const now = this.ctx.currentTime;

    if (!playing) {
      this.rushGain.gain.setTargetAtTime(0.015, now, 0.2);
      this.rushFilter.frequency.setTargetAtTime(320, now, 0.2);
      return;
    }

    const speedNorm = Math.min(1, Math.max(0, (speed - 18) / 28));
    const carveNorm = Math.min(1, Math.abs(angularVel) / 2.2);

    const targetFreq = grounded
      ? 420 + speedNorm * 680 + carveNorm * 580
      : 750 + speedNorm * 500;
    const targetGain = grounded
      ? 0.065 + speedNorm * 0.065 + carveNorm * 0.055
      : 0.032;

    this.rushFilter.frequency.setTargetAtTime(targetFreq, now, 0.06);
    this.rushGain.gain.setTargetAtTime(targetGain, now, 0.06);
  }

  private get output(): AudioNode | null {
    return this.masterGain ?? (this.ctx ? this.ctx.destination : null);
  }

  public playJump(): void {
    if (!this.ctx || !this.noiseBuffer || !this.output || this.muted) return;
    const now = this.ctx.currentTime;

    // Rising splash whoosh
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 2.0;
    filter.frequency.setValueAtTime(420, now);
    filter.frequency.exponentialRampToValueAtTime(1950, now + 0.22);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.output);
    src.start(now);
    src.stop(now + 0.3);
  }

  public playLanding(impactSpeed: number): void {
    if (!this.ctx || !this.noiseBuffer || !this.output || this.muted) return;
    const now = this.ctx.currentTime;
    const strength = Math.min(1, Math.max(0.25, impactSpeed / 14));

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1400 * strength + 350, now);
    filter.frequency.exponentialRampToValueAtTime(240, now + 0.24);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.24 * strength, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.output);
    src.start(now);
    src.stop(now + 0.28);
  }

  public playCoin(isAerial: boolean): void {
    if (!this.ctx || !this.output || this.muted) return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    const baseFreq = isAerial ? 987.77 : 783.99; // B5 for aerial, G5 for surface
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.498, now + 0.085);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.16, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);

    osc.connect(gain);
    gain.connect(this.output);
    osc.start(now);
    osc.stop(now + 0.24);
  }

  public playLoopStart(): void {
    if (!this.ctx || !this.noiseBuffer || !this.output || this.muted) return;
    const now = this.ctx.currentTime;

    // 1. Resonant jet/turbine whoosh sweep as you commit over the rim
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 3.6;
    filter.frequency.setValueAtTime(280, now);
    filter.frequency.exponentialRampToValueAtTime(2800, now + 0.48);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.28, now + 0.08);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.55);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.output);
    src.start(now);
    src.stop(now + 0.58);

    // 2. Rising synth power-up hum matching the whip acceleration
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(165, now);
    osc.frequency.exponentialRampToValueAtTime(520, now + 0.48);

    const oscFilter = this.ctx.createBiquadFilter();
    oscFilter.type = 'lowpass';
    oscFilter.frequency.setValueAtTime(600, now);
    oscFilter.frequency.exponentialRampToValueAtTime(2400, now + 0.48);

    const oscGain = this.ctx.createGain();
    oscGain.gain.setValueAtTime(0.001, now);
    oscGain.gain.linearRampToValueAtTime(0.11, now + 0.06);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.52);

    osc.connect(oscFilter);
    oscFilter.connect(oscGain);
    oscGain.connect(this.output);
    osc.start(now);
    osc.stop(now + 0.55);
  }

  public playLoopBonus(loopCount = 1): void {
    if (!this.ctx || !this.output || this.muted) return;
    const now = this.ctx.currentTime;

    // 1. Sub-bass speed-boost thump as you rocket out of the loop
    const sub = this.ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(135, now);
    sub.frequency.exponentialRampToValueAtTime(46, now + 0.28);

    const subGain = this.ctx.createGain();
    subGain.gain.setValueAtTime(0.32, now);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);

    sub.connect(subGain);
    subGain.connect(this.output);
    sub.start(now);
    sub.stop(now + 0.34);

    // 2. Shimmering major-9th synth fanfare (steps brighter with streak!)
    const pitchBoost = Math.pow(1.06, Math.min(4, Math.max(0, loopCount - 1)));
    const notes = [523.25, 659.25, 783.99, 987.77, 1174.66]; // C5 E5 G5 B5 D6

    for (let i = 0; i < notes.length; i++) {
      const start = now + i * 0.048;
      const freq = notes[i] * pitchBoost;

      const osc1 = this.ctx.createOscillator();
      osc1.type = 'triangle';
      osc1.frequency.setValueAtTime(freq, start);

      const osc2 = this.ctx.createOscillator();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(freq * 2.004, start);

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(0.16, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.42);

      const gain2 = this.ctx.createGain();
      gain2.gain.setValueAtTime(0.001, start);
      gain2.gain.linearRampToValueAtTime(0.06, start + 0.02);
      gain2.gain.exponentialRampToValueAtTime(0.001, start + 0.38);

      osc1.connect(gain);
      osc2.connect(gain2);
      gain.connect(this.output);
      gain2.connect(this.output);

      osc1.start(start);
      osc2.start(start);
      osc1.stop(start + 0.45);
      osc2.stop(start + 0.4);
    }

    // 3. Sparkling high-frequency spray shimmer
    if (this.noiseBuffer) {
      const shimmer = this.ctx.createBufferSource();
      shimmer.buffer = this.noiseBuffer;

      const hp = this.ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(2200, now);
      hp.frequency.exponentialRampToValueAtTime(5200, now + 0.38);

      const sGain = this.ctx.createGain();
      sGain.gain.setValueAtTime(0.14, now);
      sGain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);

      shimmer.connect(hp);
      hp.connect(sGain);
      sGain.connect(this.output);
      shimmer.start(now);
      shimmer.stop(now + 0.45);
    }
  }

  public playCrash(): void {
    if (!this.ctx || !this.noiseBuffer || !this.output || this.muted) return;
    const now = this.ctx.currentTime;

    // 1. Low impact thud
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(150, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.32);

    const oscGain = this.ctx.createGain();
    oscGain.gain.setValueAtTime(0.32, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);

    osc.connect(oscGain);
    oscGain.connect(this.output);
    osc.start(now);
    osc.stop(now + 0.36);

    // 2. Heavy water splash crunch
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1250, now);
    filter.frequency.exponentialRampToValueAtTime(260, now + 0.45);
    filter.Q.value = 0.8;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.28, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.48);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.output);
    src.start(now);
    src.stop(now + 0.5);
  }
}
