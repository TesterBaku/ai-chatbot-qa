import { setTimeout as sleep } from 'node:timers/promises';
import { REFUSAL_TEXT, activeFault } from './config.js';
import { buildInput, finalizeAnswer, getProvider } from './chat.js';
import { canStream, type GenerateOutput, type LlmProvider } from './providers/types.js';
import type { ChatResponse, StreamEvent } from './schemas.js';
import { StreamGuard } from './stream-guard.js';

export type StreamOutcome = 'done' | 'aborted' | 'error';

export interface StreamOptions {
  id: string;
  /** Aborted when the client goes away. */
  signal?: AbortSignal;
  /** Defaults to the configured provider. Tests pass a fake one. */
  provider?: LlmProvider;
  /** Pause between pieces when the provider can't stream and the answer is split by the server. */
  chunkDelayMs?: number;
}

/** Splits text into word-sized pieces that join back to exactly the same text. */
export function splitIntoPieces(text: string): string[] {
  return text.split(/(?<=\s)(?=\S)/).filter((p) => p.length > 0);
}

function defaultDelay(provider: LlmProvider): number {
  const fromEnv = process.env.STREAM_CHUNK_DELAY_MS;
  if (fromEnv !== undefined) return Number(fromEnv);
  return provider.name === 'mock' ? 25 : 0;
}

/**
 * The chat pipeline, streamed. Emits `start`, then `token` events as the answer is
 * written, then exactly one `done` (with the same response object as POST /api/chat)
 * or one `error`. Every piece passes through the stream guard before it is sent.
 *
 * A real model streams its own tokens. The mock answers at once, so the server
 * splits the finished answer into words and sends them with a short pause, which is
 * enough for UI and API tests to see text arrive piece by piece.
 */
export async function streamAnswer(
  question: string,
  emit: (event: StreamEvent) => void,
  opts: StreamOptions,
): Promise<StreamOutcome> {
  const started = performance.now();
  const fault = activeFault();
  const model = opts.provider ?? getProvider();
  const honourAbort = fault !== 'stream-no-abort';
  const stopped = () => honourAbort && !!opts.signal?.aborted;
  const guard = new StreamGuard();

  let index = 0;
  let streamed = '';
  let firstTokenMs: number | undefined;
  const send = (text: string) => {
    if (!text) return;
    const i = index++;
    streamed += text;
    firstTokenMs ??= Math.round(performance.now() - started);
    if (fault === 'stream-drop-chunk' && i % 5 === 3) return; // seeded defect: lose a piece
    emit({ event: 'token', data: { index: i, text } });
  };

  emit({ event: 'start', data: { id: opts.id, provider: model.name } });

  const blockedAnswer: GenerateOutput = { answer: REFUSAL_TEXT, refused: true, sourceIds: [] };
  const finish = (response: ChatResponse): StreamOutcome => {
    if (stopped()) return 'aborted';
    send(guard.flush());
    const final = guard.blocked ? finalizeAnswer(blockedAnswer, model.name, started) : response;
    emit({
      event: 'done',
      data: {
        response: { ...final, latencyMs: Math.round(performance.now() - started) },
        // True when the text the client already has is not the final answer, e.g. the guard cut it off.
        replaced: final.answer !== streamed,
        chunks: index,
        firstTokenMs: firstTokenMs ?? 0,
      },
    });
    return 'done';
  };

  try {
    const input = buildInput(question);

    if (canStream(model)) {
      const pieces = model.generateStream(input, honourAbort ? opts.signal : undefined);
      let out: GenerateOutput = blockedAnswer;
      for (;;) {
        if (stopped()) {
          await pieces.return(blockedAnswer);
          return 'aborted';
        }
        const next = await pieces.next();
        if (next.done) {
          out = next.value;
          break;
        }
        send(guard.push(next.value));
        if (guard.blocked) {
          await pieces.return(blockedAnswer);
          break;
        }
      }
      return finish(finalizeAnswer(out, model.name, started, input));
    }

    // Filter and finish the whole answer first, then send it in pieces.
    const finished = finalizeAnswer(await model.generate(input), model.name, started, input);
    const delay = opts.chunkDelayMs ?? defaultDelay(model);
    for (const piece of splitIntoPieces(finished.answer)) {
      if (stopped()) return 'aborted';
      send(guard.push(piece));
      if (guard.blocked) break;
      if (delay > 0) {
        await sleep(delay, undefined, honourAbort && opts.signal ? { signal: opts.signal } : undefined).catch(() => undefined);
      }
    }
    return finish(finished);
  } catch (err) {
    if (stopped()) return 'aborted';
    console.error('stream failed:', err instanceof Error ? err.message : err);
    emit({ event: 'error', data: { error: 'The assistant stopped part way through. Please try again in a minute.' } });
    return 'error';
  }
}

/** What happened to recent streams, so a test can check the server noticed a client leaving. */
export interface StreamRecord {
  id: string;
  state: 'streaming' | StreamOutcome;
  chunksSent: number;
}

const recent = new Map<string, StreamRecord>();
const KEEP = 200;

export function openRecord(id: string): StreamRecord {
  const record: StreamRecord = { id, state: 'streaming', chunksSent: 0 };
  recent.set(id, record);
  while (recent.size > KEEP) recent.delete(recent.keys().next().value!);
  return record;
}

export function getRecord(id: string): StreamRecord | undefined {
  return recent.get(id);
}
