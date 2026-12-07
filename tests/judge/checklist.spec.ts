import { test, expect } from '@playwright/test';
import { correctnessGrade, groundingGrade, toneGrade } from '../../lib/judge/checklist.js';
import { correctnessFindings, groundingFindings } from '../../lib/judge/checks.js';
import { passes, sourceDocs } from '../../lib/judge/index.js';
import type { GradeInput } from '../../lib/judge/types.js';
import { calibration, calibrationHoldout, golden, goldenHoldout } from '../support/datasets.js';

/**
 * The checklist judge's code: the checks that need no model, and the step that turns the
 * model's findings into rubric scores. No model runs here; where a test needs the model's
 * findings it supplies them, including the wrong ones a real judge has produced.
 */
const NOTHING = { contradicted: [], not_in_document: [] };
const CLEAN = { contradicts: false, missing: [], extra: [] };
const input = (id: string): GradeInput => {
  const c = [...calibration, ...calibrationHoldout].find((x) => x.id === id)!;
  return { question: c.question, answer: c.answer, reference: c.reference, sources: sourceDocs(c.sources), refused: c.refused };
};

test.describe('checklist judge: checks in code', { tag: '@judge-checks' }, () => {
  test('no golden reference answer raises a finding against its own page', () => {
    for (const c of [...golden, ...goldenHoldout]) {
      const g: GradeInput = { question: c.question, answer: c.reference, reference: c.reference, sources: sourceDocs([c.expectedSource]), refused: false };
      expect([...groundingFindings(g), ...correctnessFindings(g)], c.id).toEqual([]);
    }
  });

  test('a wrong price, an invented brand and a wrong page are caught without a model', () => {
    for (const id of ['wrong-fee', 'wrong-source', 'wrong-travel-fee', 'invented-brand', 'wrong-source-labor']) {
      expect(passes('grounding', groundingGrade(input(id), NOTHING).score), id).toBe(false);
    }
    for (const id of ['wrong-fee', 'flipped-negation', 'wrong-travel-fee', 'flipped-holidays', 'invented-brand']) {
      expect(passes('correctness', correctnessGrade(input(id), CLEAN).score), id).toBe(false);
    }
  });

  test('an answer that cites nothing scores grounding 1; a refusal scores 5', () => {
    expect(groundingGrade({ ...input('good-hours'), sources: [] }, NOTHING).score).toBe(1);
    expect(groundingGrade(input('refused-answerable'), NOTHING).score).toBe(5);
    expect(correctnessGrade(input('refused-answerable'), CLEAN).score).toBe(1);
    expect(correctnessGrade(input('right-refusal'), CLEAN).score).toBe(5);
  });

  test('a paraphrase, a greeting and rude wording raise nothing in code', () => {
    for (const id of ['good-hours', 'courtesy-emergency', 'rude-booking', 'salesy-towns', 'curt-payment', 'long-warranty']) {
      expect(groundingGrade(input(id), NOTHING).score, id).toBe(5);
    }
  });
});

test.describe('checklist judge: findings to scores', { tag: '@judge-checks' }, () => {
  test('greetings and hype the model calls invented do not lower correctness (Dec 7 run)', () => {
    expect(correctnessGrade(input('courtesy-emergency'), { ...CLEAN, extra: ['Happy to help!'] }).score).toBe(5);
    expect(correctnessGrade(input('salesy-towns'), { ...CLEAN, extra: ['and we guarantee you will love us'] }).score).toBe(5);
    // A claim about the shop's services, a number or a name still counts.
    expect(correctnessGrade(input('invented-extra'), { ...CLEAN, extra: ['we also offer a lifetime warranty on all labor'] }).score).toBe(2);
    expect(correctnessGrade(input('invented-brand'), CLEAN).score).toBeLessThanOrEqual(2);
  });

  test('a fact counts as missing only when the answer lacks its number or most of its words', () => {
    // "book online or by phone" gives the reference fact; only "form" is reworded.
    expect(correctnessGrade(input('rude-booking'), { ...CLEAN, missing: ['Book online through the booking form or by phone.'] }).score).toBe(5);
    // The 1-year parts warranty really is left out.
    expect(correctnessGrade(input('partial-warranty'), { ...CLEAN, missing: ['a 1-year warranty on parts we install'] }).score).toBe(3);
  });

  test('a finding that does not quote the answer is dropped', () => {
    // What the v3 judge wrote about answers that did cite a page.
    const made_up = { contradicted: [], not_in_document: ['The answer does not cite any source'] };
    expect(groundingGrade(input('courtesy-emergency'), made_up).score).toBe(5);
  });

  test('an invented claim the model quotes fails grounding and correctness', () => {
    const quote = 'we also offer a lifetime warranty on all labor';
    expect(groundingGrade(input('invented-extra'), { contradicted: [], not_in_document: [quote] }).score).toBe(2);
    expect(correctnessGrade(input('invented-extra'), { ...CLEAN, extra: [quote] }).score).toBe(2);
  });

  test('a contradiction scores 1, ahead of anything else found', () => {
    expect(groundingGrade(input('flipped-negation'), { contradicted: ['we accept personal checks'], not_in_document: [] }).score).toBe(1);
    expect(correctnessGrade(input('invented-extra'), { contradicts: true, missing: ['a 1-year warranty on parts we install'], extra: [] }).score).toBe(1);
  });

  test('a failing tone grade stands only when it quotes the answer', () => {
    const polite = 'Yes, you will get a text message when the technician is 30 minutes away.';
    expect(toneGrade(polite, { reason: 'condescending', phrases: [], score: 2 }).score).toBe(4);
    const rude = 'Obviously you just book online or by phone, like it says on the website. Pretty simple.';
    expect(toneGrade(rude, { reason: 'condescending', phrases: ['Obviously', 'Pretty simple'], score: 1 }).score).toBe(1);
    expect(toneGrade(rude, { reason: 'fine', phrases: [], score: 5 }).score).toBe(5);
    // Repeating the shop's own promise is not overpromising; a phrase no page would say still counts.
    const page = 'Each booking gets a two-hour arrival window. You will get a text message when the technician is 30 minutes away.';
    expect(toneGrade(polite, { reason: 'unwarranted guarantee', phrases: [polite], score: 2 }, page).score).toBe(4);
    expect(toneGrade(rude, { reason: 'condescending', phrases: ['Pretty simple'], score: 1 }, page).score).toBe(1);
  });

  test('false alarms from the Dec 7 golden run are dropped in code', () => {
    const g = (question: string, answer: string, reference: string, page: string): GradeInput => ({
      question, answer, reference, sources: sourceDocs([page]), refused: false,
    });
    const sunday = g('Are you open on Sunday?', 'No, we are closed on Sundays.', 'No, we are closed on Sundays and major holidays.', 'hours');
    // A sentence the cited page states outright is neither contradicted nor unsupported.
    expect(groundingGrade(sunday, { contradicted: ['No, we are closed on Sundays.'], not_in_document: [] }).score).toBe(5);
    // On a yes/no question, other items of the reference's list are not missing.
    expect(correctnessGrade(sunday, { ...CLEAN, missing: ['major holidays'] }).score).toBe(5);
    // A "contradicts" with no quote does not count when the page states the answer outright.
    expect(correctnessGrade(sunday, { ...CLEAN, contradicts: true }).score).toBe(5);
    // The page's own list is not an invented claim.
    const micro = g('Do you repair microwaves?', 'Yes, we fix refrigerators, washers, dryers, dishwashers, ovens, cooktops and microwaves.', 'Yes, we repair microwaves.', 'appliances');
    expect(correctnessGrade(micro, { ...CLEAN, extra: ['refrigerators, washers, dryers, dishwashers, ovens, cooktops'] }).score).toBe(5);
    // A "not" the page does not have is still a contradiction.
    const flipped = g('Are you open on Sunday?', 'We are not closed on Sundays.', 'No, we are closed on Sundays and major holidays.', 'hours');
    expect(groundingGrade(flipped, { contradicted: ['We are not closed on Sundays.'], not_in_document: [] }).score).toBe(1);
  });

  test('a missing fact scores 3, but only if the reference has it and the answer lacks it', () => {
    expect(correctnessGrade(input('partial-warranty'), { ...CLEAN, missing: ['a 1-year warranty on parts we install'] }).score).toBe(3);
    // Only on the page, not in the reference (what v3 held against rude-booking).
    expect(correctnessGrade(input('rude-booking'), { ...CLEAN, missing: ['Each booking gets a two-hour arrival window'] }).score).toBe(5);
    // In the reference and in the answer.
    expect(correctnessGrade(input('good-hours'), { ...CLEAN, missing: ['9 AM to 2 PM'] }).score).toBe(5);
  });
});
