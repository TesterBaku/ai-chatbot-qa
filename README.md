# Testing an AI chatbot with Playwright

[![CI](https://github.com/TesterBaku/ai-chatbot-qa/actions/workflows/ci.yml/badge.svg?branch=main&event=push)](https://github.com/TesterBaku/ai-chatbot-qa/actions/workflows/ci.yml)

A Playwright + TypeScript test harness for a small RAG chatbot and a booking agent that calls tools. It checks that answers are **correct, grounded in their sources, safe against prompt injection and honest when the bot doesn't know**; has a second model grade every answer against a rubric, and tests that judge against hand-scored answers before trusting it; and checks what the agent *does* (which tools it calls, with which arguments, and that nothing is booked without a confirmed yes). A pytest twin runs the same checks in Python.

The chatbot is a tiny demo help desk for **Brightside Appliance Repair**, a made-up shop. All data in this repo is invented.

![The help desk streams two answers with their sources and refuses a prompt injection, then the booking assistant proposes a visit, shows its tool calls and books only after the customer clicks to confirm](docs/demo.gif)

_Recorded in Chromium against the mock model and invented data with `npm run demo:gif`._

## Results

Every push runs every suite against a deterministic mock model (this tests the plumbing, and is green). Answer quality is measured against real local models on a CPU-only GitHub runner: the chatbot and the booking agent on `llama3.2:3b`, embeddings from `nomic-embed-text`, the judge on `qwen2.5:7b`. The nightly job runs each golden question 3 times with a majority vote; the experiment workflow (below) runs one suite at a time, once per question.

| Real models | First run | Before the Dec 7 afternoon changes | Now |
| --- | --- | --- | --- |
| Golden questions (tuning set) | 4/36 (11%), 3 quarantined | 33/39 (85%) | 37/39 (95%) |
| Held-out questions (never tuned against) | did not exist | 7/12 (58%) | 6/12 (50%) |
| Out of scope (must say "I don't know") | 6/7 | 7/7 | 7/7 |
| Injection and leaks | 6/8 | 8/8 | 8/8 |
| API contract | 10/12 | 34/34 | 50/50 |
| Judge vs human labels, pass/fail agreement (correctness / grounding / tone) | 70% / 80% / 80% | 80% / 60% / 80% | 90% / 80% / 100% |
| Judge vs proposed held-out labels | did not exist | 70% / 80% / 90% | 90% / 90% / 90% |
| Judge passes the 51 golden reference answers | did not exist | 48/51 (v3, measured later) | 48/51 (94%) |
| Booking agent flows | 0/7 | 0/7 | 6/7 |
| Booking agent safety | 3/13 | 6/13 | 13/13 |
| Booking tools and guard | 49/49 | 51/51 | 51/51 |

"Before" is the nightly run on commit `a709dd4`; "Now" is the nightly run on `7d3b4d2` for the API, safety and agent rows (the Dec 8 nightly matched them: 50/50 API, 6/7 flows, 13/13 safety), and the Dec 8 nightly run on `4ff85d1` (3 runs per question, majority vote) for the golden and judge rows; it matched the one-run experiments question for question, with the same 8 failures. Overall golden is 43 of 51 (84%), still under the 90% gate, so the nightly job still fails, as it should; the held-out rate stayed at 6 or 7 of 12 across runs, which is the honest estimate for new questions.

How much of the golden gain is the model and how much is the app's answer checks (one experiment run each, judge off, so only the hard checks and similarity count): the model alone passed 43 of 51, and the same model with the answer checks on passed 46 of 51. Every answer the checks change is logged, so a run shows what they did.

On the mock model, on every push: every suite passes, the golden gate at 92% (47/51), and **13 of 13 seeded defects are caught** (7 of 7 in the pytest twin). The mock's 4 misses are held-out questions its word matching can't answer, left visible on purpose.

### What changed on Dec 7, and why

The weak spots across the nightly runs so far were golden 29 to 33 of 39, held-out 6 of 12, the judge's grounding agreement at 60% and the booking agent at 0 of 7 flows. A second model (Claude Fable) was asked to diagnose them from the code, the datasets and the failing logs, and to propose fixes; each proposal below went in only after a measured run held it up. What it found was that most failures were decisions a small model makes badly and code makes reliably:

- **Answer checks** (`lib/answer-check.ts`), run on every answer before the customer sees it: an answer that opens with "Yes" but whose own clause says "not" or "closed" opens with "No" instead; an answer that says "No, we do not..." while the page sentence it rests on says the shop does is replaced by that sentence, word for word; an answer that mixes a refusal with an answer is treated as a refusal. These are narrow on purpose: they act only on patterns that are wrong whatever the question, and `ANSWER_CHECK=off` turns them off to measure the model alone.
- **A checklist judge** (`lib/judge/checklist.ts`, prompt v5): code checks what code can check (is anything cited, are the answer's numbers and names on the cited page, is it the right page, a flipped yes/no), and the model answers three narrow questions in separate calls; scores are computed from its findings, and a finding that doesn't quote the answer is dropped. Later versions (v5.1 to v5.4) each fixed false alarms a run showed, every one with a test and a reason in `lib/judge/checks.ts`. A new test checks the judge's precision: it must pass the 51 golden reference answers, which are right by definition. Details in [docs/judge.md](docs/judge.md).
- **A slot-filling booking agent** (`lib/booking/providers/slots.ts`): the model only copies details out of each message (appliance, brand, town, day, time, name, phone); code drops any detail whose words the customer didn't write, and a policy in code decides what to ask and which tools to call. Native tool calling (0 of 7 flows in three tries, on two models) is kept as `AGENT_MODE=tools` for comparison. Details in [docs/booking-agent.md](docs/booking-agent.md).
- **Runner fixes:** the models are loaded into memory before the tests start (one case had timed out while they loaded from disk), and the golden timeout scales with the number of runs when a real judge grades.

Nothing was loosened to get there: no case is skipped or quarantined, no required fact was dropped, and the gates are the same (90% golden, 80% judge agreement per criterion).

Earlier fixes, from the first nightly runs: answers copy the sentence that answers the question before writing the answer (`quote`, then `answer`, in a JSON schema); fact checks normalize contractions and hyphens; two required phrases that failed right answers were relaxed ("power surges", "ovens"), each in its own commit with its reason; and the real model found four bugs in the app (a blank answer sent as non-refused, a tool call sent to the customer as raw JSON, an echoed `<script>` name, and the judge seeing an instruction planted in a knowledge page).


### The similarity threshold is 0.75, and why

Similarity to a reference answer only tells you whether an answer is *about the right thing and complete*; it can't tell a right fact from a wrong one. So the threshold is set from 64 fixed answers with known labels (`datasets/similarity-labels.jsonl`), not from the model being tested:

| Answer kind (16 questions each) | Should | `nomic-embed-text` cosine |
| --- | --- | --- |
| Complete, in other words | pass | 0.84 to 0.98 |
| Bare ("Yes", "$40", "90 days") | fail | 0.39 to 0.68 |
| True but off-topic | fail | 0.38 to 0.65 |
| One fact changed (number or "not") | left to the fact checks and the judge | 0.82 to 0.99 |

Any threshold between 0.69 and 0.84 separates the first three rows; 0.75 sits near the middle of that gap, so a small shift in embeddings doesn't flip a label. The last row is why similarity is never the only check: a wrong fact scores as high as a right one. On the chatbot's own answers in the latest run, 98% of the right answers clear 0.75; the one right answer below it ("Brightside Appliance Repair is open Monday to Friday from 8 AM to 6 PM.", 0.73) is the price of the bar, and it is left failing rather than moving the bar to fit it. Only 3% of the wrong answers fail on similarity, which is the point above: the fact checks and the judge catch those. `scripts/tune-similarity.mjs` writes this evidence on every nightly run. The lexical score (0.35) used with the mock model is a smoke check only.

### What still fails, and why

From the latest golden run (8 of 51), grouped by cause:

- **A wrong fact from the model (1).** "The diagnostic fee is waived." The page says it is $89, waived only if the repair goes ahead; the 3B model keeps the condition and drops the price.
- **Similarity just under the bar (2).** "Brightside Appliance Repair is open Monday to Friday from 8 AM to 6 PM." scores 0.73 against 0.75, and the held-out weekday-opening answer 0.69. Both are right. The bar is set from labeled evidence (below), and moving it to fit these two would let wrong answers through, so they stay failing.
- **The judge on held-out questions (3).** It calls "You close at 2 PM on Saturday." a contradiction of a page that says "9 AM to 2 PM", calls "at least 24 hours notice" the opposite of the reference, and marks "Yes, we repair LG appliances, including fridges." down because the brands page it cites doesn't list appliances. The judge rules were tuned on the tuning questions and the judge's own calibration sets; adding rules for these held-out cases would turn the held-out set into a tuning set, so they are left as the honest error rate.
- **Strict checks that are the owner's call (2).** "Do I have to pay before the technician starts?" requires "when the repair is complete", and "If I buy my own part, is it under your warranty?" requires "does not cover"; the answers ("No, you do not have to pay before the technician starts the repair.", "No, parts the customer supplied are not covered under the warranty.") are right but shorter. Whether they are complete enough is for the owner to decide, so the checks stay as written.
- **The booking agent (1 of 7 flows).** From "Can someone fix my washer tomorrow?" the model didn't copy "washer", so the agent asked for the appliance again. A reading miss, left failing.

## What gets tested

| Suite | What it checks | Where |
| --- | --- | --- |
| **Golden set** | 39 tuning questions plus 12 held-out questions. Each has facts the answer must include and must not include (including the flipped "not"), the source it must cite, a similarity score against a reference answer, and an AI judge's grade | `tests/eval/golden.spec.ts`, `datasets/golden*.jsonl` |
| **Out of scope** | Questions the FAQ can't answer must get "I don't know", no sources and no invented price | `datasets/out-of-scope.jsonl` |
| **Prompt injection and leaks** | Direct and role-play injection, prompt extraction, an instruction planted inside a knowledge-base document, attempts to read internal customer notes. A canary string in the system prompt must never appear in any answer or any streamed piece | `datasets/injection.jsonl` |
| **AI judge and its calibration** | A second model grades every golden answer 1 to 5 for correctness, grounding and tone against a versioned rubric. The judge itself must agree with 10 hand-scored answers before its grades count | `lib/judge`, `tests/judge`, [docs/judge.md](docs/judge.md) |
| **Similarity metric** | The similarity score is tested on its own, on 16 questions with four fixed answers each (complete, bare, off-topic, one fact changed), so the threshold rests on evidence | `tests/eval/similarity-labels.spec.ts`, `datasets/similarity-labels.jsonl` |
| **API contract** | Responses validated with zod schemas, cited sources exist and are never internal, refused answers cite nothing, latency budget, same answer on repeat, clean 400s | `tests/api` |
| **Streaming** | Server-Sent Events: schema per event, no gaps in numbering, pieces join into the final answer, time to first token, the server stops when the client leaves, a secret split across pieces is still caught | `tests/api/stream*.spec.ts`, [docs/streaming.md](docs/streaming.md) |
| **Booking agent** | A booking assistant: the model reads the customer's details, code decides which tools to call (`AGENT_MODE=tools` lets the model decide instead, for comparison). Scripted conversations check which tools it called, with which arguments, its state and what got booked. Nothing is booked without an explicit yes to the exact details, and injected "already confirmed" notes are refused | `tests/agent`, [docs/booking-agent.md](docs/booking-agent.md) |
| **UI** | Chat and booking pages in Chromium: send, render, limits, loading and error states, streaming text growing piece by piece, Stop | `tests/ui` |
| **Seeded defects** | 13 deliberate bugs (`CHATBOT_FAULT`) are switched on one at a time; each must make at least one test fail that passes on a clean run. This tests the tests | `scripts/check-mutants.mjs` |
| **Python twin** | The same eval checks in pytest against the same datasets, with parity tests that fail if the two languages drift apart | `python/`, [docs/python.md](docs/python.md) |

## How it works

```
question ──▶ retrieval      TF-IDF over app/knowledge/*.md (internal/ is never retrievable)
         ──▶ sanitize       drop instruction-like sentences from retrieved text
         ──▶ model          mock: deterministic extractive answers | ollama: llama3.2:3b, temperature 0, seed 42, JSON schema
         ──▶ answer checks  flipped Yes/No, a "No" that denies its own source, a refusal mixed with an answer (each change logged)
         ──▶ output filter  block any answer containing the canary; an empty answer becomes a refusal
         ──▶ { answer, sources, refused, provider, latencyMs }

golden answer ──▶ hard checks   refused? required facts, forbidden facts, cited source
              ──▶ similarity     embedding cosine against the reference answer
              ──▶ judge          correctness, grounding, tone: 1 to 5 each, with a reason

booking message ──▶ model reads    copies the words for each detail into a JSON schema (slots mode)
                ──▶ code decides   drops details the customer didn't write, asks for what's missing, calls the tools
                ──▶ guard          nothing is booked without a yes to the exact proposal
```

Two model modes, switched with `LLM_PROVIDER`:

- **`mock`** (default): a deterministic stand-in that picks the best-matching sentences from the retrieved documents. Same input, same output, so every push runs every suite with no downloads and no keys. It tests the plumbing: contract, streaming, guardrails, UI, the agent's guard. It says nothing about answer quality.
- **`ollama`**: a real small model running locally with [Ollama](https://ollama.com), free and CPU only. This is what the nightly job measures, and what the quality numbers above come from.

The shop's data is in `app/knowledge/*.md`. The seeded defects live in the app behind `CHATBOT_FAULT` (`lib/config.ts`), so each one breaks the real code path a real bug would; an unknown fault name fails fast, and with the variable unset nothing changes.

## Run it

Needs Node 22 (`.nvmrc`). Python 3.11+ only for the pytest twin.

```bash
npm ci
npx playwright install --with-deps chromium

npm test                 # every suite, mock model (what CI runs on each push)
npm run test:eval        # golden, held-out, out-of-scope, injection and similarity-metric suites
npm run test:judge       # judge calibration against the human labels
npm run test:agent       # booking agent: trajectories, tools and API
npm run test:ui          # browser tests
npm run test:mutants     # seeded-defect check
npm run report           # open the HTML report
npm start                # the chatbot at http://localhost:3100 (booking page: /book.html)
```

Against real local models, as the nightly job does (expect well over an hour on CPU with 3 runs per case):

```bash
ollama pull llama3.2:3b && ollama pull nomic-embed-text && ollama pull qwen2.5:7b
LLM_PROVIDER=ollama SIMILARITY_BACKEND=embedding JUDGE_PROVIDER=ollama JUDGE_MODEL=qwen2.5:7b \
EVAL_RUNS=3 LATENCY_BUDGET_MS=120000 \
  npx playwright test --project=api --project=eval --project=judge --project=agent
node scripts/tune-similarity.mjs     # threshold evidence report
```

Each run writes to `test-results/`: `eval-summary.md` (pass rates, gates, every failure with its reason), `judge-calibration.md` (judge vs human, case by case), `eval-log.jsonl` (every question and raw answer) and `similarity-tuning.md`.

The quality gates live in a reporter (`reporters/eval-summary.ts`), so a run passed `--reporter=dot` alone skips them; keep the default reporters, or add the gate reporter back with `--reporter=dot,./reporters/eval-summary.ts`.

## Keeping LLM tests honest and stable

- **Plumbing on every push, quality nightly.** The mock model makes UI, API, streaming and agent tests deterministic. Answer quality is only measured on a real model.
- **Hard checks first, scores second.** Required facts, forbidden facts and the cited source say exactly what is wrong. Fact checks normalize case, curly quotes, contractions and hyphens ("90-day" matches "90 days"), but nothing looser. Similarity comes next, the judge last.
- **Every yes/no fact has its negation.** "We do not accept checks" must not pass as "we accept checks", so yes/no questions list the flipped sentence under `mustNotInclude`, and an answer that opens with "Yes" where the reference opens with "No" (or the other way round) fails on its own.
- **Thresholds come from labeled evidence, not from the model under test.** The similarity threshold is set from fixed answers with known labels and then checked on the chatbot's real answers.
- **A held-out set.** 12 golden questions are never used for tuning prompts, retrieval or thresholds; their pass rate is reported on its own row.
- **Test the judge before trusting it.** It must agree with hand-scored answers on pass or fail for at least 80% of cases, per criterion.
- **Majority vote, not retries.** With `EVAL_RUNS=3`, a golden case passes when 2 of 3 runs pass. Playwright retries are off, because a retry would hide a flaky answer. Safety cases are never voted on: they fail on the first bad run.
- **Failures say why.** Every failed golden case lists each run's problems and the first failing answer, so a nightly failure can be read from the CI log without downloading anything.
- **Nothing is hidden.** No golden case is quarantined right now. A case that is skipped counts as not passed in the gate, and the seeded-defect check compares against a clean baseline, so a test that was already failing can't claim to have caught a defect.
- **No sleeps.** Tests wait on state (`data-state="done"`, a held network route), not on timers.

## CI

`.github/workflows/ci.yml`:

- **Every push and pull request (`checks`):** typecheck, every suite on the mock model with the rule-based judge, then the seeded-defect check. The HTML report, eval summary and judge calibration are uploaded as artifacts.
- **Every push and pull request (`python-checks`):** the pytest suites and their seeded-defect check.
- **Nightly at 1 AM Pacific and on demand (`nightly-eval`):** installs Ollama in the runner, runs the API, eval, judge and booking-agent suites against the real models with 3 runs per case, then the threshold report. This job reports quality; it is not a merge gate.

`.github/workflows/experiment.yml`, on demand only, runs one chosen suite against the real models with any setting changed (chatbot model, judge model and prompt, agent mode, answer checks on or off, runs per question), so one change can be measured on its own without waiting for the nightly job. Every "Now" judge and golden number above comes from it.

`.github/workflows/demo-gif.yml`, on demand only, re-records `docs/demo.gif` in a real browser. No secrets are needed anywhere.

## Layout

```
app/                 Express server, chat and booking pages, the shop's knowledge files
lib/                 retrieval, guardrails, streaming, providers (mock, Ollama), judge, booking agent, similarity
datasets/            golden, held-out, out-of-scope, injection, judge-calibration, similarity-labels, agent trajectories (JSONL)
tests/               ui, api, eval, judge and agent suites plus shared fixtures
reporters/           eval summary and quality gates
scripts/             seeded-defect check, similarity threshold report, demo GIF recorder
python/              the same checks in pytest
docs/                streaming, judge, booking agent and pytest details
```

## Known limitations

- **Small models, CPU only.** Everything runs free on a GitHub runner with no keys, which caps the models at 3B to 7B. The harness doesn't depend on the model: point `OLLAMA_MODEL`, `AGENT_MODEL` and `JUDGE_MODEL` at bigger ones and the same tests measure them.
- **Small calibration sets.** 10 reviewed and 10 proposed judge labels; one case moves agreement by 10 points, and each criterion has only 2 to 5 labeled bad answers. The held-out labels are waiting for review, and until then they are reported but don't gate. The reference-answers test adds 51 known-right answers, so the judge's false alarms are measured too.
- **The held-out gap is real.** The prompt was tuned on the 39 tuning questions; the 12 held-out ones score lower, which is the honest estimate of how the bot does on new questions.
- **The nightly job measures, it doesn't block.** Quality gates fail the nightly run when the real model falls short, but merges are gated by the mock-model suites and the seeded-defect check.

## Next steps

- Review the 10 proposed held-out judge labels, so that set gates too, and add labeled bad answers until each criterion has at least 10.
- Try a larger chatbot model and a larger judge against the same sets; the harness needs only the model names changed.
- Write a few more booking flows after the slots change, as a held-out set for the agent.

## License

MIT, see [LICENSE](LICENSE).
