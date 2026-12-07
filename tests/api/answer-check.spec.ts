import { test, expect } from '@playwright/test';
import { checkAnswer, contradictsContext, repairYesNo } from '../../lib/answer-check.js';
import { buildInput, finalizeAnswer } from '../../lib/chat.js';
import { REFUSAL_TEXT } from '../../lib/config.js';
import type { StreamingLlmProvider } from '../../lib/providers/types.js';
import type { StreamEvent } from '../../lib/schemas.js';
import { streamAnswer } from '../../lib/stream.js';
import { golden, goldenHoldout } from '../support/datasets.js';

/**
 * The answer consistency checks (lib/answer-check.ts), in process. The wrong answers
 * here are the real model's, copied from nightly runs; the right answers are every
 * golden reference, which the checks must leave exactly as they are.
 */
const context = (question: string) => buildInput(question).context.map((c) => c.text);

test.describe('answer consistency checks', { tag: '@answer-check' }, () => {
  const flipped: [question: string, answer: string, fixed: string][] = [
    ['Are you open on Sunday?', 'Yes, we are closed on Sundays.', 'No, we are closed on Sundays.'],
    ['Are you open on major holidays?', 'Yes, we are closed on major holidays.', 'No, we are closed on major holidays.'],
    ['Do you service commercial kitchen equipment?', 'Yes, we do not service commercial kitchen equipment.', 'No, we do not service commercial kitchen equipment.'],
    ['Do you accept personal checks?', "Yes, we don't accept personal checks.", "No, we don't accept personal checks."],
    [
      'If I buy and supply my own part, is it under your warranty?',
      'Yes, parts the customer supplied are not covered under the warranty.',
      'No, parts the customer supplied are not covered under the warranty.',
    ],
  ];
  for (const [question, answer, fixed] of flipped) {
    test(`"${answer}" opens with No instead`, () => {
      expect(repairYesNo(question, answer)).toMatchObject({ answer: fixed, note: expect.any(String) });
    });
  }

  const leftAlone: [question: string, answer: string][] = [
    ['Do you repair microwaves?', 'Yes, we fix microwaves, but we do not repair blenders.'],
    ['Can I cancel my visit for free?', 'Yes, you can cancel for free up to 24 hours before your visit.'],
    ['Are you closed on Sunday?', 'Yes, we are closed on Sundays.'],
    ['Do I have to pay before the technician starts the repair?', 'No, you do not have to pay before the technician starts the repair.'],
    ['What is the late cancellation fee?', 'The late cancellation fee is $40.'],
  ];
  for (const [question, answer] of leftAlone) {
    test(`"${answer}" is left alone`, () => {
      expect(repairYesNo(question, answer)).toEqual({ answer });
    });
  }

  test('a "No" that denies its own source sentence is found', () => {
    expect(contradictsContext('No, we do not repair microwaves.', context('Do you repair microwaves?'))).toContain('microwaves');
    expect(
      contradictsContext('No, Brightside Appliance Repair is not open on weekdays.', context('What time do you open on weekdays?')),
    ).toContain('8 AM to 6 PM');
  });

  test('a "No" that its source sentence supports is not', () => {
    expect(contradictsContext('No, we do not repair blenders.', context('Can you repair my blender?'))).toBeUndefined();
    expect(contradictsContext('No, the warranty does not cover power surge damage.', context('Does the warranty cover power surge damage?'))).toBeUndefined();
    expect(contradictsContext('No, we do not repair Tesla cars.', context('Do you repair Tesla cars?'))).toBeUndefined();
  });

  test('no golden reference answer is changed', () => {
    for (const c of [...golden, ...goldenHoldout]) {
      const input = buildInput(c.question);
      const out = { answer: c.reference, refused: false, sourceIds: [c.expectedSource] };
      expect(checkAnswer(out, input), c.id).toEqual({ out, notes: [] });
    }
  });

  test('the pipeline sends the source sentence in place of an answer that denies it', () => {
    const input = buildInput('Do you repair microwaves?');
    const res = finalizeAnswer({ answer: 'No, we do not repair microwaves.', refused: false, sourceIds: ['brands'] }, 'ollama', performance.now(), input);
    expect(res.answer).toBe('Yes, we fix refrigerators, washers, dryers, dishwashers, ovens, cooktops and microwaves.');
    expect(res.sources).toEqual(['appliances']);
    expect(res.refused).toBe(false);
  });

  test('a refusal always reads as a refusal', () => {
    const input = buildInput('Do you work on LG fridges?');
    const res = finalizeAnswer({ answer: 'Yes, we repair LG appliances, including fridges.', refused: true, sourceIds: [] }, 'ollama', performance.now(), input);
    expect(res).toMatchObject({ refused: true, sources: [], answer: REFUSAL_TEXT });
  });

  test('a streamed answer that is repaired afterwards is marked as replaced', async () => {
    const pieces = ['Yes, ', 'we are closed ', 'on Sundays.'];
    const events: StreamEvent[] = [];
    const provider: StreamingLlmProvider = {
      name: 'ollama',
      async generate() {
        throw new Error('not used');
      },
      async *generateStream() {
        yield* pieces;
        return { answer: pieces.join(''), refused: false, sourceIds: ['hours'] };
      },
    };
    await streamAnswer('Are you open on Sunday?', (e) => events.push(e), { id: 'repair', provider });
    const done = events.find((e) => e.event === 'done');
    expect(done?.data).toMatchObject({ replaced: true, response: { answer: 'No, we are closed on Sundays.' } });
  });
});
