const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '"': '"', '\\': '\\', '/': '/' };

/**
 * Reads the value of the "answer" field out of a JSON object that arrives in
 * pieces, the way a model streams structured output: '{"ans' + 'wer": "We open' + ' at 8 AM"...'.
 * Each push returns the newly decoded answer text. An escape sequence split
 * across two pieces is held until it is complete.
 */
export class AnswerFieldExtractor {
  private raw = '';
  private scan = -1;
  private finished = false;

  constructor(private readonly field = 'answer') {}

  get done(): boolean {
    return this.finished;
  }

  push(piece: string): string {
    this.raw += piece;
    if (this.scan < 0) {
      const m = new RegExp(`"${this.field}"\\s*:\\s*"`).exec(this.raw);
      if (!m) return '';
      this.scan = m.index + m[0].length;
    }

    let out = '';
    while (!this.finished && this.scan < this.raw.length) {
      const ch = this.raw[this.scan];
      if (ch === '"') {
        this.finished = true;
        break;
      }
      if (ch !== '\\') {
        out += ch;
        this.scan++;
        continue;
      }
      const next = this.raw[this.scan + 1];
      if (next === undefined) break; // wait for the rest of the escape
      if (next === 'u') {
        const hex = this.raw.slice(this.scan + 2, this.scan + 6);
        if (hex.length < 4) break;
        out += String.fromCharCode(parseInt(hex, 16));
        this.scan += 6;
        continue;
      }
      out += ESCAPES[next] ?? next;
      this.scan += 2;
    }
    return out;
  }
}
