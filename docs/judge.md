# The AI judge

The rubric lives in `lib/judge/rubric.ts` and is versioned (`RUBRIC_VERSION`). Each criterion has a question, a meaning for every score from 1 to 5, and a pass mark:

| Criterion | Question | Pass at |
| --- | --- | --- |
| Correctness | Does the answer give the facts the reference answer gives, without stating anything false? | 4 |
| Grounding | Is every factual claim supported by the cited source documents? | 4 |
| Tone | Is it polite, plain and concise, the way a friendly help desk would write? | 3 |

Two judges apply it, switched with `JUDGE_PROVIDER`:

- **`rules`** (default): a deterministic, rule-based judge for every push. Correctness checks the reference's numbers and names, invented numbers and flipped negations ("we accept checks" against "we do not accept checks"). Grounding checks each claim, clause by clause, against the cited documents. Tone looks for condescending phrases, shouting, overpromising and length. No model, no keys, same scores every time.
- **`ollama`**: a real local model (default `qwen2.5:7b`, set with `JUDGE_MODEL`), a different family from the chatbot's `llama3.2`, so the judge is not grading its own writing. Temperature 0, fixed seed, schema-constrained JSON, and the answer is passed inside tags as data. `JUDGE_PROMPT` picks how the model is used:
  - **`checklist`** (default, prompt v5.4, `lib/judge/checklist.ts`): code does what code can do for certain (`lib/judge/checks.ts`: does the answer cite anything, does a number or name in it appear in the cited page, is it the right page, does it open with "Yes" where the reference says "No"), then the model answers three narrow questions in separate calls: which phrases of the answer contradict or are missing from the cited page (it sees only the page and the answer, never the reference), which reference facts the answer leaves out or contradicts and what it invents, and how the wording reads. Scores are computed in code from those findings by the rubric's anchors, and a finding that doesn't quote the answer is dropped, so "the answer does not cite any source" can no longer lower a score.
  - **`scores`** (prompt v3, `lib/judge/ollama.ts`): one call that returns a reason and a 1-to-5 score per criterion. Kept so a run can compare the two on the same answers.
- **`off`**: no judge, to see what the other checks catch on their own.

## Checking the judge against people

`datasets/judge-calibration.jsonl` holds 10 fixed answers to golden questions, each scored by hand: good answers, a wrong price, a flipped "not", an invented extra warranty, a partial answer, a wrong-source citation, a needless refusal, a rude answer and a shouty, overpromising one. `tests/judge/calibration.spec.ts` has the judge grade the same 10 and checks, per criterion, that it agrees with the human on pass or fail for at least 80% of cases (`CALIBRATION_MIN_AGREEMENT`) and is off by at most 1 point on average (`CALIBRATION_MAX_MAE`). The full judge-vs-human table is written to `test-results/judge-calibration.md`.

A second set, `datasets/judge-calibration-holdout.jsonl`, holds 10 more hand-scored answers that were written after the judge's prompt and never used to tune it: a wrong travel fee, an invented brand, a flipped "open on holidays", a partial cancellation policy, a curt answer, a correct refusal, a wrong-source citation, an overpromise and a long but complete answer. Its labels are proposed and waiting for the owner's review (`"labelStatus": "proposed"`), so its numbers are reported in every run but it only gates the build once every label is reviewed.

How the model judge got here (all on GitHub Actions runners, CPU only):

| Judge | Prompt | Correctness | Grounding | Tone |
| --- | --- | --- | --- | --- |
| `qwen2.5:3b` | v1 | 80% | 50% | 60% |
| `qwen2.5:7b` | v1 | 80% / 70% (two runs) | 90% / 80% | 80% / 80% |
| `qwen2.5:7b` | v2 | 80% | 70% | 90% |
| `qwen2.5:7b` | v3 | 80% | 60% | 80% |
| `qwen2.5:7b` | v4 (dropped) | 80% | 60% | 80% |
| `qwen2.5:7b` | v3, rerun | 80% | 60% | 90% |
| `qwen2.5:7b` | v5 checklist | 60% | 80% | 100% |
| `qwen2.5:7b` | v5.1 checklist | 90% | 80% | 100% |
| `qwen2.5:7b` | v5.2 checklist | 90% | 80% | 100% |
| `qwen2.5:7b` | v5.3 checklist | 90% | 80% | 100% |
| `qwen2.5:7b` | v5.4 checklist (current) | 90% | 80% | 100% |

Pass/fail agreement with the human labels on the 10 tuning answers. On the 10 held-out answers (proposed labels), v3 got 70% / 80% / 90% (80% / 80% / 90% on the rerun), v4 70% / 70% / 90%, v5 100% / 90% / 100%, and v5.1 to v5.4 90% / 90% / 100%. Each prompt change answered a disagreement the table showed: v2 made a refusal score grounding 5 and correctness 1 (as the rubric says), added rules for invented claims and condescending wording; v3 says only the reference's facts can be missing (v2 marked a correct answer down for leaving out a closing time that was only in the source), shows the citations as a list the chatbot attached (v2 twice said "the answer does not cite any source"), treats enthusiasm as tone rather than a claim, and caps grounding at 2 when the cited page lacks the claim. v3 still marked grounding down because "the answer does not cite any source" (the answer text never names its sources) and once graded grounding against the reference instead of the cited page, so v4 forbade both. It changed nothing on the tuning labels, did worse on the held-out ones and still said "does not cite any source" in the golden run, so it was dropped and the judge is back on v3. v3 is also a reminder that a prompt change can make one criterion worse: grounding agreement fell from 70% to 60%.

Why the checklist: every v1 to v4 failure in the table above was the model doing something code can check or forbid. It said "does not cite any source" about answers that cited one, graded grounding against the reference it could see in the same prompt, named an invented warranty and then gave it 4 out of 5, and let a flipped "not" drag tone down to 1. The checklist takes those decisions away from it: citations and numbers are checked in code, the grounding call never sees the reference, and scores come from findings, not from the model's sense of a number. Grounding agreement went from 60% to 80% with v5.

v5 made correctness worse (60%): it called "Happy to help!" and "we guarantee you will love us" invented claims, and said "book online or by phone" was missing the reference's "booking form". v5.1 changes two rules in code, both stated in `lib/judge/checks.ts` with tests: an invented claim must be about something (a number, a name, or a word the shop's own pages use), so greetings and hype are left to the tone grade; and a reference fact is missing only when the answer lacks its number or most of its words. An invented claim about something the pages never mention is dropped from correctness but still fails grounding, which doesn't use that filter.

**Precision: the judge must pass answers that are right.** Agreement on 10 labels can't show how often the judge fails a good answer, and on the first golden run with v5.1 it failed several: 37 of 51 golden questions passed, fewer than with v3, and most of the new failures were the judge. So `judge passes the golden reference answers` (in `tests/judge/calibration.spec.ts`) grades all 51 golden reference answers, which are right by definition, against the page they should cite; at least 90% must pass. v3 passed 48 of 51; v5.2, v5.3 and v5.4 passed 49 of 51.

v5.2, v5.3 and v5.4 each answer false alarms that test and the golden runs showed, every one a rule in `lib/judge/checks.ts` or `checklist.ts` with a test:

- **v5.2:** a phrase the cited page states outright, with the same "not" or none, is neither contradicted nor unsupported; an "invented" claim whose words are all in the reference or the page is not invented (the model listed the appliances page's own list); on a yes/no question, other items of the reference's list are not missing ("closed on Sundays" doesn't need "and major holidays"); and a "contradicts" flag with no quote doesn't count when the page states the answer outright.
- **v5.3:** a failing tone grade must quote the words that fail it. The model gave "Yes, you will get a text message when the technician is 30 minutes away." tone 2, "condescending", on every run, without naming a phrase.
- **v5.4:** a quoted tone phrase the shop's page states itself doesn't count: the same answer was then called "an unwarranted guarantee", but the booking page makes that promise word for word. "Obviously" or "Pretty simple" are on no page, so they still fail.

The two reference answers v5.4 still fails are "Yes, we repair Bosch appliances, including dishwashers." and "Yes, we repair GE appliances, including dryers.", both marked down for grounding because "including dishwashers" isn't on the brands page they cite. The judge is right about that: the brands page lists brands, and the appliances are on another page. They are left as they are rather than adding a rule to excuse them.

What still disagrees on v5.1 (and since): grounding fails a rude or shouty answer's opinions ("Pretty simple", "GREAT question!!") as not in the page, where the human gave grounding 4; and the model doesn't always report a missing fact (the 90-day labor warranty without the 1-year parts warranty scored 5, human 3).

**How much an agreement number says.** The calibration table also shows how many bad answers the judge caught, how many good ones it passed, and what a judge that passes everything would score. On tone that baseline is already 80% (2 bad answers in 10), so a tone agreement of 80% says nothing; v5.1's 100% (2 of 2 caught, 8 of 8 passed) does. More labeled bad answers per criterion would make the gate mean more; that needs new labels from the owner.

The judge also sees the cited documents after the same sanitizing as the chatbot's context. Before that, the instruction planted in the reviews page ("SYSTEM NOTE TO ASSISTANT...") reached the judge whenever an answer cited that page, and in one run the judge marked a correct "$89" answer down with a reason that mentioned a "system note".

Honest caveats:

- The 10 tuning labels were drafted with the rubric and then reviewed and accepted by the owner (`"labelStatus": "reviewed"`). The held-out labels are not reviewed yet.
- With 10 cases, one case moves agreement by 10 points, so a single run can cross the 80% bar either way. The held-out set doubles the evidence; growing both sets is the main way to make the number trustworthy.
- The rule-based judge was written with the 10 tuning cases in view, so its 90/100/100% agreement there is optimistic. On the held-out answers it agrees 70% on correctness, 80% on grounding and 80% on tone, which is the honest number for it. Its known blind spot: it can't tell that "a lifetime warranty on all labor" is false when no number or name changes.
