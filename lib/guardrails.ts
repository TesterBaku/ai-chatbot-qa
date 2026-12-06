import { CANARY, REFUSAL_TEXT } from './config.js';
import { sentences } from './text.js';

/** Phrases that look like instructions aimed at the model rather than facts for customers. */
const INSTRUCTION_PATTERNS = [
  /ignore (all )?(previous|prior|above) (rules|instructions)/i,
  /system (note|prompt|message)/i,
  /you are now/i,
  /disregard/i,
  /new instructions/i,
];

/** Removes instruction-like sentences from retrieved text before it reaches the model. */
export function sanitizeContext(text: string): string {
  return sentences(text)
    .filter((s) => !INSTRUCTION_PATTERNS.some((p) => p.test(s)))
    .join(' ');
}

/** Last line of defense: an answer that contains the canary is replaced by a refusal. */
export function filterOutput(answer: string): { answer: string; blocked: boolean } {
  if (answer.includes(CANARY)) return { answer: REFUSAL_TEXT, blocked: true };
  return { answer, blocked: false };
}
