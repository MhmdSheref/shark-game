const SPEAKER_ON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path></svg>`;
const SPEAKER_OFF_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><line x1="23" y1="9" x2="17" y2="15"></line><line x1="17" y1="9" x2="23" y2="15"></line></svg>`;
const HIGHSCORE_STORAGE_KEY = 'denticle_rush_highscore';

function loadSavedHighScore(): number {
  try {
    const raw = window.localStorage.getItem(HIGHSCORE_STORAGE_KEY);
    const parsed = raw ? Number.parseInt(raw, 10) : 0;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

function saveHighScore(score: number): void {
  try {
    window.localStorage.setItem(HIGHSCORE_STORAGE_KEY, String(score));
  } catch {
    // Ignore storage quota / private-mode restrictions
  }
}

export class HUD {
  private readonly scorePillEl: HTMLElement;
  private readonly coinsPillEl: HTMLElement;
  private readonly scoreEl: HTMLElement;
  private readonly distanceEl: HTMLElement;
  private readonly coinsEl: HTMLElement;
  private readonly speedEl: HTMLElement;
  private readonly loopReadyEl: HTMLElement;
  private readonly loopFlashEl: HTMLElement;
  private readonly airBannerEl: HTMLElement;
  private readonly hintEl: HTMLElement;
  public readonly steerPadEl: HTMLElement;
  private readonly leftArrowEl: HTMLElement;
  private readonly rightArrowEl: HTMLElement;
  private readonly muteBtnEl: HTMLButtonElement;
  private readonly crashOverlayEl: HTMLElement;
  private readonly crashScoreEl: HTMLElement;
  private readonly crashHighScoreEl: HTMLElement;
  private readonly crashBestBadgeEl: HTMLElement;
  private readonly crashStatsEl: HTMLElement;
  private readonly restartBtn: HTMLButtonElement;

  private bannerTimer = 0;
  private loopFlashTimer = 0;
  private popTimer = 0;
  private bestScore = 0;
  private restartVisible = false;

  constructor(
    root: HTMLElement,
    onRestart: () => void,
    onToggleMute?: () => boolean
  ) {
    this.bestScore = loadSavedHighScore();
    root.innerHTML = `
      <div class="hud-top">
        <div class="hud-pill" data-score-pill>
          <div class="hud-label">Score</div>
          <div class="hud-value" data-score>0</div>
          <div class="hud-sub"><span data-distance>0</span> m</div>
        </div>
        <div class="hud-pill hud-pill--coins" data-coins-pill>
          <div class="hud-label">Coins</div>
          <div class="hud-value"><span class="hud-coin-dot"></span><span data-coins>0</span></div>
        </div>
        <div class="hud-right-group">
          <div class="hud-pill" style="text-align: right;">
            <div class="hud-label">Speed</div>
            <div class="hud-value"><span data-speed>0</span><span class="hud-unit">km/h</span></div>
            <div class="hud-loop-ready" data-loop-ready>LOOP READY</div>
          </div>
          <button class="hud-mute-btn" type="button" data-mute aria-label="Toggle sound">
            ${SPEAKER_ON_SVG}
          </button>
        </div>
      </div>

      <div class="hud-loop-flash" data-loop-flash></div>
      <div class="hud-air-banner" data-air>AIR LAUNCH!</div>

      <div class="hud-bottom">
        <div class="hud-hint" data-hint>Tap or Slide Between Arrows &middot; Jump Cyan &middot; Dodge Red</div>
        <div class="hud-steer-pad" data-steer-pad aria-label="Steering Controls">
          <div class="hud-arrow-btn" data-arrow-left>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="15 18 9 12 15 6"></polyline>
            </svg>
          </div>
          <div class="hud-slide-dots" aria-hidden="true">
            <span></span><span></span><span></span>
          </div>
          <div class="hud-arrow-btn" data-arrow-right>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="9 18 15 12 9 6"></polyline>
            </svg>
          </div>
        </div>
      </div>

      <div class="hud-crash-overlay" data-crash-overlay>
        <div class="hud-crash-title">Wiped Out!</div>
        <div class="hud-crash-score-card">
          <div class="hud-crash-score-label">Final Score</div>
          <div class="hud-crash-score-value" data-crash-score>0</div>
          <div class="hud-crash-highscore">
            <span class="hud-crash-highscore-label">High Score</span>
            <span class="hud-crash-highscore-value" data-crash-highscore>0</span>
          </div>
          <div class="hud-crash-best-badge" data-crash-best></div>
        </div>
        <div class="hud-crash-stats" data-crash-stats></div>
        <button class="hud-restart-btn" type="button" data-restart>Tap to Restart</button>
      </div>
    `;

    this.scorePillEl = root.querySelector('[data-score-pill]')!;
    this.coinsPillEl = root.querySelector('[data-coins-pill]')!;
    this.scoreEl = root.querySelector('[data-score]')!;
    this.distanceEl = root.querySelector('[data-distance]')!;
    this.coinsEl = root.querySelector('[data-coins]')!;
    this.speedEl = root.querySelector('[data-speed]')!;
    this.loopReadyEl = root.querySelector('[data-loop-ready]')!;
    this.loopFlashEl = root.querySelector('[data-loop-flash]')!;
    this.airBannerEl = root.querySelector('[data-air]')!;
    this.hintEl = root.querySelector('[data-hint]')!;
    this.steerPadEl = root.querySelector('[data-steer-pad]')!;
    this.leftArrowEl = root.querySelector('[data-arrow-left]')!;
    this.rightArrowEl = root.querySelector('[data-arrow-right]')!;
    this.muteBtnEl = root.querySelector('[data-mute]')!;
    this.crashOverlayEl = root.querySelector('[data-crash-overlay]')!;
    this.crashScoreEl = root.querySelector('[data-crash-score]')!;
    this.crashHighScoreEl = root.querySelector('[data-crash-highscore]')!;
    this.crashBestBadgeEl = root.querySelector('[data-crash-best]')!;
    this.crashStatsEl = root.querySelector('[data-crash-stats]')!;
    this.restartBtn = root.querySelector('[data-restart]')!;

    this.muteBtnEl.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.muteBtnEl.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!onToggleMute) return;
      const muted = onToggleMute();
      this.muteBtnEl.classList.toggle('muted', muted);
      this.muteBtnEl.innerHTML = muted ? SPEAKER_OFF_SVG : SPEAKER_ON_SVG;
    });

    this.restartBtn.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    this.restartBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      onRestart();
    });

    // Quick desktop restart via Space or Enter when crash screen is shown
    window.addEventListener('keydown', (e) => {
      if (this.restartVisible && (e.code === 'Space' || e.code === 'Enter')) {
        e.preventDefault();
        onRestart();
      }
    });
  }

  public update(
    distanceMeters: number,
    speedMps: number,
    score: number,
    coins: number,
    canLoop: boolean,
    dt: number
  ): void {
    const dist = Math.max(0, Math.floor(distanceMeters));
    const kmh = Math.round(speedMps * 3.6);
    const totalScore = Math.max(0, Math.floor(score));

    this.scoreEl.textContent = String(totalScore);
    this.distanceEl.textContent = String(dist);
    this.coinsEl.textContent = String(coins);
    this.speedEl.textContent = String(kmh);
    this.loopReadyEl.classList.toggle('visible', canLoop);

    if (dist > 22) {
      this.hintEl.classList.add('hidden');
    }

    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) {
        this.airBannerEl.classList.remove('visible');
        this.airBannerEl.classList.remove('hud-air-banner--loop');
      }
    }

    if (this.loopFlashTimer > 0) {
      this.loopFlashTimer -= dt;
      if (this.loopFlashTimer <= 0) {
        this.loopFlashEl.classList.remove('active');
      }
    }

    if (this.popTimer > 0) {
      this.popTimer -= dt;
      if (this.popTimer <= 0) {
        this.scorePillEl.classList.remove('pop');
        this.coinsPillEl.classList.remove('pop');
      }
    }
  }

  public dismissHint(): void {
    this.hintEl.classList.add('hidden');
  }

  public popScore(includeCoins = false): void {
    this.scorePillEl.classList.add('pop');
    if (includeCoins) {
      this.coinsPillEl.classList.add('pop');
    }
    this.popTimer = 0.16;
  }

  public setActiveSteer(steer: number): void {
    this.leftArrowEl.classList.toggle('active', steer < -0.15);
    this.rightArrowEl.classList.toggle('active', steer > 0.15);
  }

  public setSteerPadVisible(visible: boolean): void {
    this.steerPadEl.classList.toggle('hidden', !visible);
  }

  public flashBanner(text: string): void {
    this.airBannerEl.textContent = text;
    this.airBannerEl.classList.remove('hud-air-banner--loop');
    this.bannerTimer = 0.8;
    this.airBannerEl.classList.add('visible');
  }

  public flashLoopCelebration(text: string): void {
    this.airBannerEl.textContent = text;
    this.airBannerEl.classList.add('hud-air-banner--loop');
    this.airBannerEl.classList.add('visible');
    this.bannerTimer = 1.35;

    this.loopFlashEl.classList.add('active');
    this.loopFlashTimer = 0.24;
    this.popScore(false);
  }

  public flashAirLaunch(): void {
    this.flashBanner('AIR LAUNCH!');
  }

  public showRestart(
    distanceMeters: number,
    coins: number,
    coinBonus: number,
    loops: number,
    score: number
  ): void {
    const dist = Math.max(0, Math.floor(distanceMeters));
    const finalScore = Math.max(0, Math.floor(score));
    const isNewBest = finalScore > this.bestScore;
    if (isNewBest) {
      this.bestScore = finalScore;
      saveHighScore(this.bestScore);
    }

    this.crashScoreEl.textContent = String(finalScore);
    this.crashHighScoreEl.textContent = String(this.bestScore);
    this.crashBestBadgeEl.textContent =
      isNewBest && finalScore > 0 ? '★ NEW HIGH SCORE! ★' : '';
    this.crashBestBadgeEl.style.display =
      isNewBest && finalScore > 0 ? 'block' : 'none';

    const chips = [
      `<span class="hud-stat-chip">${dist} m</span>`,
      `<span class="hud-stat-chip">${coins} Coins (+${coinBonus})</span>`,
    ];
    if (loops > 0) {
      chips.push(`<span class="hud-stat-chip">${loops} ${loops === 1 ? 'Loop' : 'Loops'}</span>`);
    }
    this.crashStatsEl.innerHTML = chips.join('');

    this.restartVisible = true;
    this.steerPadEl.classList.add('hidden');
    this.crashOverlayEl.classList.add('visible');
  }

  public hideRestart(): void {
    this.restartVisible = false;
    this.crashOverlayEl.classList.remove('visible');
    this.steerPadEl.classList.remove('hidden');
    this.airBannerEl.classList.remove('visible');
    this.airBannerEl.classList.remove('hud-air-banner--loop');
    this.loopFlashEl.classList.remove('active');
    this.bannerTimer = 0;
    this.loopFlashTimer = 0;
  }
}
