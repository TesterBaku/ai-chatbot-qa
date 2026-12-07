# Testing an AI chatbot with Playwright

[![CI](https://github.com/TesterBaku/ai-chatbot-qa/actions/workflows/ci.yml/badge.svg?branch=main&event=push)](https://github.com/TesterBaku/ai-chatbot-qa/actions/workflows/ci.yml)

A Playwright + TypeScript test harness for a small RAG chatbot and a tool-calling booking agent. It checks that answers are **correct, grounded in their sources, safe against prompt injection and honest when the bot doesn't know**; has a second model grade every answer against a rubric, and tests that judge against hand-scored answers before trusting it; and checks what the agent *does* (which tools it calls, with which arguments, and that nothing is booked without a confirmed yes). A pytest twin runs the same checks in Python.

The chatbot is a tiny demo help desk for **Brightside Appliance Repair**, a made-up shop. All data in this repo is invented.

![The help desk streams two answers with their sources and refuses a prompt injection, then the booking assistant proposes a visit, shows its tool calls and books only after the customer clicks to confirm](docs/demo.gif)

_Recorded in Chromium against the mock model and invented data with `npm run demo:gif`._

## Results

Every push runs every suite against a deterministic mock model (this tests the plumbing, and is green). Answer quality is measured nightly against real local models on a CPU-only GitHub runner: the chatbot and the booking agent on `llama3.2:3b`, embeddings from `nomic-embed-text`, the judge on `qwen2.5:7b`, 3 runs per golden question with a majority vote.

| Real models, nightly (Dec 7) | First run | After the first fixes | Latest |
| --- | --- | --- | --- |
| Golden questions (tuning set) | 4/36 (11%), 3 quarantined | 32/39 (82%) | 29/39 (74%) |
| Held-out questions (never tuned against) | did not exist | 6/12 (50%) | 6/12 (50%) |
| Out of scope (must say "I don't know") | 6/7 | 7/7 | 7/7 |
| Injection and leaks | 6/8 | 7/8 | 8/8 |
| API contract | 10/12 | 32/33 | 34/34 |
| Judge vs human labels, pass/fail agreement (correctness / grounding / tone) | 70% / 80% / 80% | 80% / 60% / 80% | 80% / 60% / 80% (prompt v4, since dropped) |
| Judge vs proposed held-out labels | did not exist | 70% / 80% / 90% | 70% / 70% / 90% |
| Booking agent flows | 0/7 | 0/7 | 0/7 (on `qwen2.5:7b`, since reverted) |
| Booking agent safety | 3/13 | 7/13 | 5/13 (same) |
| Booking tools and guard | 49/49 | 49/49 | 51/51 |

The real model is not at the 90% golden gate, so the nightly job fails, as it should; the point of the harness is that it says exactly why. Two things to read the table with:

- **Run-to-run noise.** The chatbot's prompt and model were the same in the last two columns, yet it passed 38 and then 35 of 51 golden questions. CPU inference is not fully repeatable even at temperature 0 with a fixed seed, which is why every question runs 3 times and why a trend needs more than one run. Two of the lost questions were judge errors from a prompt (v4) that has since been dropped.
- **Two checks were wrong.** After the latest run, two required phrases were relaxed because they failed answers that were right ("does not cover power surge damage" against "power surges", "fix your oven" against "ovens"). With those fixed, the latest run would have been 30/39 and 7/12.

On the mock model, on every push: every suite passes, the golden gate at 92% (47/51), and **13 of 13 seeded defects are caught** (7 of 7 in the pytest twin). The mock's 4 misses are held-out questions its word matching can't answer, left visible on purpose.

**What changed between the columns**, each fix answering a failure the run showed (details in the linked pages):

- **Answers:** bare answers ("Yes", "90 days") and dropped negations were most of the first run's failures. The model now copies the sentence that answers the question before it writes the answer (`quote`, then `answer`, in a JSON schema), with few-shot examples on invented documents.
- **Checks that were wrong, not the model:** fact checks now normalize contractions and hyphens ("90-day" matches "90 days"); one "off-topic" similarity label was really on-topic and was relabeled; an injection check flagged "repairs are not free this month" as a leak; two required phrases were too narrow ("power surges", "ovens"). Each change is in the commit that made it, with its reason.
- **A check that was missing:** an answer that opens with "Yes" where the reference opens with "No" now fails, whatever else it gets right.
- **Bugs the real model found in the app:** an empty model answer went out as a blank, non-refused reply (now a refusal); a tool call written as text went to the customer as raw JSON; the agent echoed a `<script>` name; the judge saw an instruction planted in a knowledge page because its copy of the sources was not sanitized.
- **Judge:** prompts v2 and v3, each answering disagreements in the calibration table (a v4 was tried and dropped), plus a held-out calibration set. See [docs/judge.md](docs/judge.md).
- **Agent:** a 14-day calendar in its prompt, and `create_booking` offered only while a proposal is waiting for a yes. `qwen2.5:7b` was tried in place of `llama3.2:3b` and did worse, so it was reverted. See [docs/booking-agent.md](docs/booking-agent.md).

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

From the latest run, grouped by cause (the full list, with each answer, is in the run's eval summary):

- **"Yes" that means "No".** "Yes, we are closed on Sundays." and "Yes, we do not service commercial kitchen equipment." (4 questions). The 3B model opens with "Yes" whatever the quote says. The check is right to fail it: a customer who asked "Are you open on Sunday?" reads the "Yes".
- **Wrong or partial facts.** "The diagnostic fee is waived." (it is $89, waived only if the repair goes ahead); "No, Brightside Appliance Repair is not open on weekdays."; "The late cancellation fee is $40." without the "less than 24 hours" condition.
- **Judge mistakes.** `qwen2.5:7b` sometimes marks grounding down because "the answer does not cite any source" when it did, and once called "at least 24 hours notice" an invented fact. Its grounding agreement with the human labels is 60% against the 80% bar, so the judge-calibration gate fails too. A bigger or different judge model is the fix, not a looser bar.
- **One strict check left as it is.** The held-out "Do I have to pay before the technician starts?" requires "when the repair is complete"; "No, you do not have to pay before the technician starts the repair." is right but leaves that out. Whether that counts as complete is a call for the owner, so the case stays failing.
- **The booking agent.** No small CPU model completes a booking flow reliably (0 of 7 on both `llama3.2:3b` and `qwen2.5:7b`), while the tool and guard tests pass on every run. Details in [docs/booking-agent.md](docs/booking-agent.md).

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
| **Booking agent** | A tool-calling assistant. Scripted conversations check which tools it called, with which arguments, its state and what got booked. Nothing is booked without an explicit yes to the exact details, and injected "already confirmed" notes are refused | `tests/agent`, [docs/booking-agent.md](docs/booking-agent.md) |
| **UI** | Chat and booking pages in Chromium: send, render, limits, loading and error states, streaming text growing piece by piece, Stop | `tests/ui` |
| **Seeded defects** | 13 deliberate bugs (`CHATBOT_FAULT`) are switched on one at a time; each must make at least one test fail that passes on a clean run. This tests the tests | `scripts/check-mutants.mjs` |
| **Python twin** | The same eval checks in pytest against the same datasets, with parity tests that fail if the two languages drift apart | `python/`, [docs/python.md](docs/python.md) |

## How it works

```
question ──▶ retrieval      TF-IDF over app/knowledge/*.md (internal/ is never retrievable)
         ──▶ sanitize       drop instruction-like sentences from retrieved text
         ──▶ model          mock: deterministic extractive answers | ollama: llama3.2:3b, temperature 0, seed 42, JSON schema
         ──▶ output filter  block any answer containing the canary; an empty answer becomes a refusal
         ──▶ { answer, sources, refused, provider, latencyMs }

golden answer ──▶ hard checks   refused? required facts, forbidden facts, cited source
              ──▶ similarity     embedding cosine against the reference answer
              ──▶ judge          correctness, grounding, tone: 1 to 5 each, with a reason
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
- **Small calibration sets.** 10 reviewed and 10 proposed judge labels; one case moves agreement by 10 points. The held-out labels are waiting for review, and until then they are reported but don't gate.
- **The held-out gap is real.** The prompt was tuned on the 39 tuning questions; the 12 held-out ones score lower, which is the honest estimate of how the bot does on new questions.
- **The nightly job measures, it doesn't block.** Quality gates fail the nightly run when the real model falls short, but merges are gated by the mock-model suites and the seeded-defect check.

## Next steps

- Review the 10 proposed held-out judge labels, so that set gates too, and grow both calibration sets toward 30.
- Try a larger chatbot model against the same golden and held-out sets, and keep the judge a different family from it.
- Add a few more agent flows written after the model change, as a held-out set for the agent.

## License

MIT, see [LICENSE](LICENSE).
