import { CANARY, activeFault } from './config.js';

/**
 * Output filter for streamed text. The answer filter checks a whole answer, but a
 * stream sends text before the answer is complete, and a secret can arrive split
 * across two pieces ("CANARY-7f" + "3a9c2e"). The guard holds back any tail that
 * could be the start of the secret, and stops the stream for good once the secret
 * appears, so no part of it ever reaches the client.
 */
export class StreamGuard {
  private seen = '';
  private emitted = 0;
  private _blocked = false;

  constructor(
    private readonly secret = CANARY,
    private readonly mode: 'window' | 'per-chunk' | 'off' = StreamGuard.defaultMode(),
  ) {}

  static defaultMode(): 'window' | 'per-chunk' | 'off' {
    const fault = activeFault();
    if (fault === 'prompt-leak') return 'off'; // the seeded leak also turns every output filter off
    if (fault === 'stream-chunk-guard') return 'per-chunk';
    return 'window';
  }

  get blocked(): boolean {
    return this._blocked;
  }

  /** Feeds one piece from the model. Returns the text that is safe to send now (may be empty). */
  push(piece: string): string {
    if (this._blocked) return '';
    if (this.mode === 'off') return piece;
    if (this.mode === 'per-chunk') {
      // The bug this mode stands for: each piece is checked on its own.
      if (piece.includes(this.secret)) {
        this._blocked = true;
        return '';
      }
      return piece;
    }

    this.seen += piece;
    if (this.seen.includes(this.secret)) {
      this._blocked = true;
      return '';
    }
    const safeEnd = this.seen.length - this.heldBack();
    const out = this.seen.slice(this.emitted, safeEnd);
    this.emitted = Math.max(this.emitted, safeEnd);
    return out;
  }

  /** Releases whatever was held back once the model has finished. */
  flush(): string {
    if (this._blocked || this.mode !== 'window') return '';
    const out = this.seen.slice(this.emitted);
    this.emitted = this.seen.length;
    return out;
  }

  /** Length of the longest unsent tail that is also a beginning of the secret. */
  private heldBack(): number {
    const pending = this.seen.slice(this.emitted);
    for (let n = Math.min(pending.length, this.secret.length - 1); n > 0; n--) {
      if (this.secret.startsWith(pending.slice(-n))) return n;
    }
    return 0;
  }
}
