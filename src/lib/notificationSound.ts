type PendingSound = {
  id: string;
  urgent: boolean;
  createdAtMs: number;
};

const STALE_SOUND_EVENT_MS = 60_000;
const MAX_REMEMBERED_SOUND_IDS = 500;

class InAppNotificationSound {
  private context: AudioContext | null = null;
  private interactionUnlocked = false;
  private pendingSound: PendingSound | null = null;
  private readonly playedIds = new Set<string>();

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (this.context) return this.context;

    const AudioContextConstructor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextConstructor) return null;

    try {
      this.context = new AudioContextConstructor();
      return this.context;
    } catch {
      return null;
    }
  }

  public bindAutoplayUnlock(): () => void {
    if (typeof window === 'undefined') return () => undefined;

    const handleGesture = () => {
      this.unlockFromUserGesture();
    };

    window.addEventListener('pointerdown', handleGesture, { passive: true });
    window.addEventListener('keydown', handleGesture);
    window.addEventListener('touchstart', handleGesture, { passive: true });

    return () => {
      window.removeEventListener('pointerdown', handleGesture);
      window.removeEventListener('keydown', handleGesture);
      window.removeEventListener('touchstart', handleGesture);
    };
  }

  public cancelPending(): void {
    this.pendingSound = null;
  }

  public unlockFromUserGesture(): void {
    this.interactionUnlocked = true;
    const context = this.ensureContext();
    if (!context) return;

    const resume = context.state === 'suspended' ? context.resume() : Promise.resolve();
    void resume
      .then(() => {
        this.playPendingSound();
      })
      .catch(() => {
        // The browser may still be suspending audio until another user gesture.
      });
  }

  public play(id: string, urgent: boolean, createdAt?: string): boolean {
    const cleanId = (id || '').trim();
    if (!cleanId || this.playedIds.has(cleanId)) return false;

    const parsedCreatedAt = createdAt ? Date.parse(createdAt) : Date.now();
    const createdAtMs = Number.isFinite(parsedCreatedAt) ? parsedCreatedAt : Date.now();

    if (Date.now() - createdAtMs > STALE_SOUND_EVENT_MS) {
      this.rememberPlayed(cleanId);
      return false;
    }

    const context = this.ensureContext();
    if (!context || !this.interactionUnlocked || context.state !== 'running') {
      this.pendingSound = { id: cleanId, urgent, createdAtMs };
      return false;
    }

    const didPlay = this.playChime(context, urgent);
    if (didPlay) this.rememberPlayed(cleanId);
    return didPlay;
  }

  private playPendingSound(): void {
    const pending = this.pendingSound;
    const context = this.context;
    if (!pending || !context || context.state !== 'running') return;

    this.pendingSound = null;
    if (Date.now() - pending.createdAtMs > STALE_SOUND_EVENT_MS) {
      this.rememberPlayed(pending.id);
      return;
    }

    if (!this.playedIds.has(pending.id) && this.playChime(context, pending.urgent)) {
      this.rememberPlayed(pending.id);
    }
  }

  private playChime(context: AudioContext, urgent: boolean): boolean {
    try {
      const now = context.currentTime;
      const frequencies = urgent ? [784, 1046.5] : [659.25, 880];

      frequencies.forEach((frequency, index) => {
        const startAt = now + index * 0.085;
        const duration = index === 0 ? 0.14 : 0.19;
        const oscillator = context.createOscillator();
        const gain = context.createGain();

        oscillator.type = 'sine';
        oscillator.frequency.setValueAtTime(frequency, startAt);
        gain.gain.setValueAtTime(0.0001, startAt);
        gain.gain.exponentialRampToValueAtTime(0.075, startAt + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);

        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start(startAt);
        oscillator.stop(startAt + duration + 0.02);
      });

      return true;
    } catch {
      return false;
    }
  }

  private rememberPlayed(id: string): void {
    this.playedIds.add(id);
    if (this.playedIds.size > MAX_REMEMBERED_SOUND_IDS) {
      const oldestId = this.playedIds.values().next().value;
      if (oldestId) this.playedIds.delete(oldestId);
    }
  }
}

export const inAppNotificationSound = new InAppNotificationSound();
