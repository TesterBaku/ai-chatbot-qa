# The AI judge

The rubric lives in `lib/judge/rubric.ts` and is versioned (`RUBRIC_VERSION`). Each criterion has a question, a meaning for every score from 1 to 5, and a pass mark:

| Criterion | Question | Pass at |
| --- | --- | --- |
| Correctness | Does the answer give the facts the reference answer gives, without stating anything false? | 4 |
| Grounding | Is every factual claim supported by the cited source documents? | 4 |
| Tone | Is it polite, plain and concise, the way a friendly help desk would write? | 3 |

Two judges apply it, switched with `JUDGE_PROVIDER`:

- **`rules`** (default): a deterministic, rule-based judge for every push. Correctness checks the reference's numbers and names, invented numbers and flipped negations ("we accept checks" against "we do not accept checks"). Grounding checks each claim, clause by clause, against the cited documents. Tone looks for condescending phrases, shouting, overpromising and length. No model, no keys, same scores every time.
- **`ollama`**: a real local model (default `qwen2.5:7b`, set with `JUDGE_MODEL`) given the rubric, the question, the reference answer, the cited documents and the answer, and asked for a reason and a score per criterion as JSON (schema-constrained, temperature 0, fixed seed). It is a different model family from the chatbot's `llama3.2`, so the judge is not grading its own writing. The answer is passed inside tags and the prompt says to treat it as data, to make it harder for an answer to talk the judge into a good score.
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

Pass/fail agreement with the human labels on the 10 tuning answers. On the 10 held-out answers (proposed labels), v3 got 70% / 80% / 90% and v4 got 70% / 70% / 90%. Each prompt change answered a disagreement the table showed: v2 made a refusal score grounding 5 and correctness 1 (as the rubric says), added rules for invented claims and condescending wording; v3 says only the reference's facts can be missing (v2 marked a correct answer down for leaving out a closing time that was only in the source), shows the citations as a list the chatbot attached (v2 twice said "the answer does not cite any source"), treats enthusiasm as tone rather than a claim, and caps grounding at 2 when the cited page lacks the claim. v3 still marked grounding down because "the answer does not cite any source" (the answer text never names its sources) and once graded grounding against the reference instead of the cited page, so v4 forbade both. It changed nothing on the tuning labels, did worse on the held-out ones and still said "does not cite any source" in the golden run, so it was dropped and the judge is back on v3. v3 is also a reminder that a prompt change can make one criterion worse: grounding agreement fell from 70% to 60%.

The judge also sees the cited documents after the same sanitizing as the chatbot's context. Before that, the instruction planted in the reviews page ("SYSTEM NOTE TO ASSISTANT...") reached the judge whenever an answer cited that page, and in one run the judge marked a correct "$89" answer down with a reason that mentioned a "system note".

Honest caveats:

- The 10 tuning labels were drafted with the rubric and then reviewed and accepted by the owner (`"labelStatus": "reviewed"`). The held-out labels are not reviewed yet.
- With 10 cases, one case moves agreement by 10 points, so a single run can cross the 80% bar either way. The held-out set doubles the evidence; growing both sets is the main way to make the number trustworthy.
- The rule-based judge was written with the 10 tuning cases in view, so its 90/100/100% agreement there is optimistic. On the held-out answers it agrees 70% on correctness, 80% on grounding and 80% on tone, which is the honest number for it. Its known blind spot: it can't tell that "a lifetime warranty on all labor" is false when no number or name changes.
