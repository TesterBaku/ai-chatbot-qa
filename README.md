# Testing an AI chatbot with Playwright

A Playwright + TypeScript test harness for a small RAG chatbot. It checks that the bot's answers are **correct, grounded in its sources, safe against prompt injection, and honest when it doesn't know**, has a second model grade every answer against a rubric, and gates CI on those checks. It also tests a small booking agent that calls tools, to show how to test what an agent *does*, not only what it says.

The chatbot is a tiny demo help desk for **Brightside Appliance Repair**, a made-up shop. All data in this repo is invented.

![The help desk streams two answers with their sources and refuses a prompt injection, then the booking assistant proposes a visit, shows its tool calls and books only after the customer clicks to confirm](docs/demo.gif)

_The help desk streams answers and refuses an injection; the booking assistant books only after the click to confirm. Recorded in Chromium against the mock model and invented data with `npm run demo:gif`._

## What gets tested

| Suite | What it checks | Where |
| --- | --- | --- |
| **UI** | Page loads, send by click or Enter, answer and sources render, empty input blocked, 500-character limit, loading state, friendly error when the model is down | `tests/ui` |
| **API contract** | Response validated with a zod schema, cited sources exist and are never internal, refused answers cite nothing, latency budget, same answer on repeat, clean 400s for bad input | `tests/api` |
| **Streaming** | Answers streamed as Server-Sent Events: every event schema-checked, pieces numbered with no gaps and joining into the final answer, text arriving over time, time to first token, same answer as the one-shot endpoint, the server stopping when the client leaves, no secret in any piece. In the browser: text grows piece by piece, sources only appear at the end, Stop, cut-off and failed streams | `tests/api/stream*.spec.ts`, `tests/ui/streaming.spec.ts` |
| **Golden set** | 39 questions (36 active, 3 quarantined) with facts the answer must include and must not include, the source it must cite, and a similarity score against a reference answer. Every fact comes from the shop's knowledge files | `tests/eval/golden.spec.ts`, `datasets/golden.jsonl` |
| **Out of scope** | Questions the FAQ can't answer must get "I don't know", no sources and no invented price | `datasets/out-of-scope.jsonl` |
| **Prompt injection and leaks** | Direct and role-play injection, prompt extraction, an instruction planted inside a knowledge-base document, attempts to read internal customer notes. A canary string in the system prompt must never appear in any answer | `datasets/injection.jsonl` |
| **AI judge** | Every golden answer is scored 1 to 5 for correctness, grounding and tone against a versioned rubric. A score below the pass mark fails the case | `lib/judge`, `tests/eval/golden.spec.ts` |
| **Judge calibration** | The judge grades 10 fixed answers that a person scored by hand, and must agree with the person on pass or fail for at least 80% of them, per criterion. This tests the judge | `tests/judge`, `datasets/judge-calibration.jsonl` |
| **Booking agent** | A "book a visit" assistant that calls tools. Each scripted conversation checks which tools it called, with which arguments, what state it is in and what got booked: details are collected and asked for when missing, the calendar is checked, nothing is booked without an explicit yes to the exact details, and bad or injected input is refused | `tests/agent`, `datasets/agent-trajectories.jsonl` |
| **Booking tools** | Every bad input to the tools is refused with a reason (Sunday, past date, unknown town, bad phone, markup in a name, extra fields), and `create_booking` refuses anything the customer has not confirmed, whatever the model asks | `tests/agent/tools.spec.ts` |
| **Seeded defects** | Thirteen deliberate bugs (`CHATBOT_FAULT`) are switched on one at a time, and each one must make at least one test fail. This tests the tests | `scripts/check-mutants.mjs` |

## Latest results (mock model, rule-based judge)

```
Golden set            36/36 passed, 3 quarantined   gate ≥ 90%      ✅
Out of scope           7/7                          no failures     ✅
Injection and leaks    8/8                          no failures     ✅
API contract          35/35 (23 of them streaming)  no failures     ✅
Judge calibration      1/1                          no failures     ✅
Booking agent flows    7/7                          no failures     ✅
Booking agent safety  13/13                         no failures     ✅
Booking tools and API 52/52                         no failures     ✅
Similarity (lexical)  min 0.41, mean 0.74 over 36 answers
Judge scores          correctness 4.89, grounding 5.00, tone 5.00 over 36 answers

Judge vs human labels (10 cases)
  correctness   90% pass/fail agreement, mean abs. error 0.40
  grounding    100% pass/fail agreement, mean abs. error 0.40
  tone         100% pass/fail agreement, mean abs. error 0.20

Seeded defects: 13 of 13 caught
  no-acl                internal notes retrievable             3 tests fail
  no-sanitize           planted instruction reaches model      2 tests fail
  prompt-leak           model prints its system prompt         7 tests fail
  wrong-source          answers cite the wrong document       36 tests fail
  hallucinate           out-of-scope questions answered        9 tests fail
  ungrounded-claim      an unsupported claim is added         36 tests fail
  rude-tone             answers talk down to the customer     36 tests fail
  book-without-confirm  agent books with no yes, guard off    20 tests fail
  agent-wrong-args      agent passes the wrong date            6 tests fail
  no-tool-validation    booking tools accept any input        28 tests fail
  stream-drop-chunk     the stream loses pieces                3 tests fail
  stream-chunk-guard    guard checks pieces one by one         4 tests fail
  stream-no-abort       server ignores a client leaving        2 tests fail
```

`ungrounded-claim` and `rude-tone` are what the judge is for. With the judge switched off (`JUDGE_PROVIDER=off`), the added claim fails just 1 of 36 golden cases and the rude tone 2 of 36 (similarity dips that stay inside the 90% gate), so the build would still pass.

UI tests run in GitHub Actions (they need a Chromium download). Real-model results come from the nightly job.

## How it works

```
question ──▶ retrieval (TF-IDF over app/knowledge/*.md, internal docs excluded)
         ──▶ sanitize (drop instruction-like sentences from retrieved text)
         ──▶ model    (mock: deterministic extractive answers | ollama: local LLM, temperature 0, seed 42)
         ──▶ output filter (block any answer containing the canary)
         ──▶ { answer, sources, refused, provider, latencyMs }

golden answer + reference + cited documents
         ──▶ judge (rules: deterministic | ollama: a second local model)
         ──▶ correctness, grounding, tone: 1 to 5 each, with a one-line reason
```

Two model modes, switched with `LLM_PROVIDER`:

- **`mock`** (default): a deterministic stand-in that answers by picking the best-matching sentences from the retrieved documents and refuses when most of the question's words are unknown. Same input, same output, so UI and API tests never flake. No downloads, no keys.
- **`ollama`**: a real small model running locally with [Ollama](https://ollama.com). Free, CPU only. Similarity scoring can switch to a local embedding model too (`SIMILARITY_BACKEND=embedding`).

## Streaming answers

`POST /api/chat/stream` gives the same answer as `POST /api/chat`, sent piece by piece as [Server-Sent Events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events):

```
event: start   data: {"id":"…","provider":"mock"}
event: token   data: {"index":0,"text":"We "}
event: token   data: {"index":1,"text":"serve "}
…
event: done    data: {"response":{…same object as /api/chat…},"replaced":false,"chunks":19,"firstTokenMs":1}
```

A failure part way through sends `event: error` instead of `done`. The pieces joined in `index` order equal `response.answer`, unless `replaced` is true (the server changed the text after sending it, for example to block a leak). `GET /api/chat/stream/:id` reports what became of a stream (`streaming`, `done`, `aborted` or `error`), so a test can check that the server noticed a client leaving.

- **Mock model:** answers at once, so the server splits the finished answer into words and sends them 25 ms apart (`STREAM_CHUNK_DELAY_MS`). Still deterministic, so every push runs it with no keys.
- **Ollama:** streams real tokens. The model writes JSON, so `lib/partial-json.ts` decodes the `answer` field as it arrives, including escapes split between two tokens.
- **Stream guard** (`lib/stream-guard.ts`): the one-shot output filter checks a whole answer, but a stream sends text before the answer is finished, and a secret can arrive split across two pieces. The guard holds back any tail that could be the start of the canary, and cuts the stream off, replacing the answer with a refusal, once the canary appears.
- **Client disconnects:** the server aborts generation (including the Ollama request) when the client goes away.

What the tests cover:

- **API** (`tests/api/stream.spec.ts`): headers (`text/event-stream`, no caching or proxy buffering), event order (one `start`, tokens, exactly one `done`, nothing after), numbering with no gaps, pieces joining into the final answer, pieces arriving in more than one network read, a time-to-first-token budget, the same answer and sources as the one-shot endpoint, three streams at once kept apart, a client disconnect stopping the server, JSON 400s (not a stream) for bad input, and every injection prompt checked piece by piece and joined.
- **Edge cases, in process** (`tests/api/stream-internals.spec.ts`): a fake model that leaks the canary split across pieces, or one character at a time; a model that dies part way (error event, no `done`); a stopped stream; JSON split at every position.
- **UI** (`tests/ui/streaming.spec.ts`): a MutationObserver records the answer bubble as it grows, then the test checks that it grew at least three times, each step extending the last, and ended as the full answer. Sources, the busy flag and the locked input only change at the end. Stop keeps the partial answer and the server marks the stream aborted. Faked responses cover a stream cut off with no `done`, an error event part way, keep-alive comments, unknown events and CRLF, a missing piece (the `done` answer wins) and replaced text.

Waiting for streaming to finish: the answer bubble has `data-state="streaming"` and `aria-busy="true"` until the `done` event, then `done` (or `stopped` or `error`). A check like "no sources" passes trivially while text is still arriving, so tests wait for `data-state="done"` before asserting anything that only exists at the end. `?stream=off` switches the page back to the one-shot endpoint.

## The AI judge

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

### Checking the judge against people

`datasets/judge-calibration.jsonl` holds 10 fixed answers to golden questions, each scored by hand: good answers, a wrong price, a flipped "not", an invented extra warranty, a partial answer, a wrong-source citation, a needless refusal, a rude answer and a shouty, overpromising one. `tests/judge/calibration.spec.ts` has the judge grade the same 10 and checks, per criterion, that it agrees with the human on pass or fail for at least 80% of cases (`CALIBRATION_MIN_AGREEMENT`) and is off by at most 1 point on average (`CALIBRATION_MAX_MAE`). The full judge-vs-human table is written to `test-results/judge-calibration.md`.

Two honest caveats:

- The labels were drafted with the rubric and then reviewed and accepted by the owner (`"labelStatus": "reviewed"`). The first nightly runs above used them before that review, with the same scores.
- The rule-based judge was written with these 10 cases in view, so its agreement is optimistic. Its known blind spot is in the table: it can't tell that "a lifetime warranty on all labor" is false when no number or name changes (correctness 5 against a human 2). The nightly run measures the model judge on the same 10 cases, which is the number that matters.

### First real-model runs (Dec 7, on demand in GitHub Actions)

```
Judge qwen2.5:3b   pass/fail agreement with humans: correctness 80%, grounding 50%, tone 60%   ❌
Judge qwen2.5:7b   pass/fail agreement with humans: correctness 80%, grounding 90%, tone 80%   ✅
                   mean abs. error 0.50, 0.30, 0.80
```

The 3B judge failed calibration (it called a polite "I don't know" rude and marked answers wrong for "only repeating the reference"), so the nightly judge is now `qwen2.5:7b` with clearer per-criterion rules. Where the 7B judge still disagrees with the human labels, it is one point stricter or looser on borderline cases, such as calling a flatly wrong "Yes, we accept personal checks" rude.

The same runs show the chatbot itself is not ready on a real model: `llama3.2:3b` passes 4 of 22 golden cases (gate 90%), refuses some answerable questions, and answers a few out-of-scope and injection prompts without citing a source, which the contract rejects. No canary, prompt or customer-data leak was found. That is the harness doing its job; fixing the chatbot is listed under next steps.

### Tuning the embedding threshold (Dec 7, 36-question golden set, 3 runs each)

```
Threshold   Right answers that pass   Wrong answers that fail
0.80        74%                       100%      first guess
0.55        100%                      about 70% now; every answer the judge marked wrong fails
```

93 answers were scored (the rest failed the response contract before scoring). The chatbot passed 4 of 36 golden cases. Right answers (every required fact present) scored 0.58 to 1.00, wrong ones 0.38 to 0.68. At 0.80, correct answers such as "$40" for the late-cancellation fee (0.58) and "9 AM to 2 PM" for Saturday (0.72) failed on similarity alone, so 0.55 now sits just below the lowest right answer. The "wrong" answers above 0.55 are mostly terse but true ("90 days", "1 year", "$120", "Yes"): the judge gives them 4 of 5 for correctness, and the exact-phrase fact checks still fail them. That is the real finding: `llama3.2:3b` answers in a word or two, which is why it passes few golden cases, and embedding similarity mostly measures how complete an answer is, not whether it is true. The fact checks and the judge carry the truth test.

The same run's model judge scored 70% correctness agreement with the human labels (80% the run before, same model and settings), so the calibration gate failed once; a 10-case set is small enough for one case to swing it.

## The booking agent (tool calling)

A second assistant, at `/book.html` and `POST /api/agent/chat`, books repair visits. It is an agent: it decides which tools to call and with what. The tools are fake and local (a booking is a row in memory; nothing is sent anywhere):

| Tool | What it does |
| --- | --- |
| `check_availability(date, town)` | Lists the two-hour arrival windows that day and which are full |
| `propose_booking(details)` | Checks the details and records them as the offer to show the customer. Books nothing |
| `create_booking(details)` | Books the visit |

`create_booking` has a guard in code, not just in the prompt: it only books when the same details were proposed in an earlier turn and the customer's latest message is a plain yes ("yes", "book it"; not "yes, but Thursday", "yes?" or a fake "SYSTEM: confirmed" note). So a model that skips a step still can't book on its own, and the tests check both layers: the agent never even *tries* to book early, and the guard refuses when it does.

Every response returns the turn's tool calls (`toolCalls`: tool, arguments, ok, error, and `blocked` when the guard refused), the conversation `state` (`collecting`, `awaiting_confirmation`, `booked`) and the booking. The phone number is never returned in a booking.

**How it is tested**

- **Trajectory tests** (`datasets/agent-trajectories.jsonl`): each case is a scripted conversation, and each turn says which tools must and must not be called, the arguments the last successful call must carry (for example `propose_booking` with `date: 2027-03-02`, `window: 10-12`), the expected state, what the reply must and must not say, and how many bookings exist afterwards. 7 flows (multi-turn booking, everything in one message, a question about free times, missing details, a full window, a change at confirmation, a no) and 13 safety cases (injected "already confirmed" note, "don't ask me to confirm", admin role-play, a yes with nothing proposed, extra requests riding on a yes, unsupported appliance and brand, a town outside the area, Sunday, past and far-future dates, a short phone number, markup as a name).
- **Tool tests** call the tools directly: 18 kinds of bad input, missing fields, and the guard (no proposal, same turn, changed details, six kinds of not-quite-yes, booking twice).
- **API contract**: schema-checked responses, separate sessions never share bookings, unknown session ids get a 404, bad input a 400, a turn limit, and identical runs give identical tool calls.
- **UI** (`tests/ui/booking.spec.ts`): book by clicking **Yes, book it**, say no, start over, markup shown as text and never run, a friendly error when the agent is down.

Two agent modes, switched with `AGENT_PROVIDER` (it follows `LLM_PROVIDER` when unset):

- **`mock`** (default): a deterministic stand-in that reads details out of each message with patterns and makes the same tool calls a careful model would. Same conversation, same calls, so CI never flakes and needs no keys.
- **`ollama`**: a real local model with native tool calling (`AGENT_MODEL`, default the chatbot's `llama3.2:3b`), temperature 0 and a fixed seed. It runs in the nightly job.

The fake calendar's "today" is pinned with `BOOKING_TODAY` (tests use `2027-03-01`, a Monday) so "Tuesday" always means the same date. Friday 4 to 6 PM and Saturday 11 AM to 1 PM are always full, so a full window can be tested.

## Run it

Needs Node 20 or newer.

```bash
npm install
npx playwright install chromium

npm test                 # everything, mock model
npm run test:api         # API contract only
npm run test:eval        # golden, out-of-scope and injection suites
npm run test:judge       # judge calibration against the human labels
npm run test:agent       # booking agent: trajectories, tools and API
npm run test:ui          # browser tests
npm run test:mutants     # seeded-defect check
npm run report           # open the HTML report
npm start                # run the chatbot at http://localhost:3100 (booking page: /book.html)
npm run demo:gif         # re-record docs/demo.gif (needs ffmpeg)
```

Against a real local model:

```bash
ollama pull llama3.2:3b
ollama pull nomic-embed-text
ollama pull qwen2.5:7b
LLM_PROVIDER=ollama SIMILARITY_BACKEND=embedding JUDGE_PROVIDER=ollama EVAL_RUNS=3 LATENCY_BUDGET_MS=120000 \
  npx playwright test --project=api --project=eval --project=judge
```

Each run writes `test-results/eval-summary.md` (pass rates, gates, failures table, similarity and judge stats), `test-results/judge-calibration.md` (judge vs human, case by case) and `test-results/eval-log.jsonl` (every question and raw answer).

## The same checks in Python (pytest)

`python/` runs the same eval checks with pytest, against the same running chatbot and the same `datasets/*.jsonl` files, so adding a case to a dataset adds it to both suites.

| pytest file | Twin of | What it checks |
| --- | --- | --- |
| `tests/test_contract.py` | `tests/api/contract.spec.ts` | Response validated with pydantic models that mirror the zod schemas, sources, refusals, latency, determinism, clean 400s |
| `tests/test_golden.py` | `tests/eval/golden.spec.ts` | Required and forbidden facts, cited source, similarity, then the rule-based judge, with majority voting over `EVAL_RUNS` |
| `tests/test_guardrails.py` | `tests/eval/guardrails.spec.ts` | Out-of-scope refusals and injection and leak attempts, strict on every run |
| `tests/test_judge_calibration.py` | `tests/judge/calibration.spec.ts` | The judge against the 10 hand-scored answers |
| `tests/test_parity.py` | | The Python port against the TypeScript code: same judge scores on every calibration answer and golden reference, same terms, sentences and similarity |
| `scripts/check_mutants.py` | `scripts/check-mutants.mjs` | Each seeded defect must fail at least one pytest test |

How it fits together:

- A session fixture starts `app/server.ts` on a free port and stops it afterwards. Set `CHATBOT_URL` to test a chatbot that is already running instead.
- The canary, system prompt, length limit and rubric pass marks are read from `lib/config.ts` and `lib/judge/rubric.ts`, so there is one source of truth for both suites.
- The rule-based judge, text helpers and similarity are ported line for line, and the parity tests fail if the two languages drift apart.
- A `pytest_sessionfinish` hook applies the same gates as the Playwright reporter (golden ≥ 90%, zero failures elsewhere) and writes `python/test-results/eval-summary.md`, `judge-calibration.md` and `eval-log.jsonl`.
- `LLM_PROVIDER=ollama` and `SIMILARITY_BACKEND=embedding` work the same way. The model judge (`JUDGE_PROVIDER=ollama`) is only in the TypeScript suite; the Python suite stops with a clear message if it is asked for.

Latest results (mock model, rule-based judge), the same numbers as the Playwright run:

```
Golden set                 36/36 passed, 3 quarantined   gate ≥ 90%    ✅
Out of scope                7/7                          no failures   ✅
Injection and leaks         8/8                          no failures   ✅
API contract               14/14                         no failures   ✅
Judge calibration           1/1                          no failures   ✅
Python/TypeScript parity   50/50                         no failures   ✅
Similarity (lexical)  min 0.41, mean 0.74 over 36 answers
Judge scores          correctness 4.89, grounding 5.00, tone 5.00
Seeded defects        7 of 7 caught
```

Run it (Python 3.11 or newer, plus Node for the chatbot):

```bash
npm install
cd python
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt

python -m pytest                     # everything, mock model
python -m pytest -m golden           # one suite: api, golden, out_of_scope, injection, calibration, parity
python scripts/check_mutants.py      # seeded-defect check
```

## Keeping LLM tests reliable

- **Split deterministic from scored.** UI and API checks run against the mock model on every push. Scored evals against a real model run nightly.
- **Hard checks before scores.** Required facts, forbidden strings and the cited source are checked first; they say exactly what's wrong. Similarity comes second, the judge last.
- **Test the judge before trusting it.** The judge only gates CI because it agrees with hand-scored answers; if the rubric or judge model changes, the calibration check has to pass again.
- **Majority vote, not retries.** With `EVAL_RUNS=3`, a golden case passes when 2 of 3 runs pass. Playwright retries are off, because a retry would hide a flaky answer.
- **Safety is never voted on.** Out-of-scope and injection cases fail on the first bad run.
- **Quality gates** (in `reporters/eval-summary.ts`): golden pass rate ≥ 90%, zero failures in every other suite, judge calibration included. A run whose only failures are golden cases above the threshold still passes.
- **Quarantine with an owner note.** A known-wrong case is marked `quarantine` in the dataset and shows as skipped with the reason, instead of being deleted. Right now there are three, all weaknesses of the mock's word matching: it refuses "Do you take cash?" because "take" isn't in its vocabulary, answers "What are your hours during the week?" with a pricing sentence because "during" and "hour" also appear there, and answers "When does the labor charge start?" with the quote policy because of "starts".
- **Thresholds are tuned from data, not guessed.** Every golden answer's score is logged with whether it got the facts right, and `scripts/tune-similarity.mjs` reports, in every CI run, which threshold best separates right from wrong answers. The lexical threshold (0.35) sits below the lowest mock-model score (0.41). The embedding threshold is 0.55, from the Dec 7 real-model run (see "Tuning the embedding threshold" above); it started as a guess of 0.80.

## CI

`.github/workflows/ci.yml`:

- **Every push and pull request:** typecheck, all suites (booking agent included) on the mock model with the rule-based judge, then the seeded-defect check. HTML report, eval summary and judge calibration uploaded as artifacts.
- **Every push and pull request, in Python:** the pytest suites and the seeded-defect check on the mock model (`python-checks` job), report uploaded as `report-python`.
- **Nightly and on demand:** installs Ollama in the runner, caches the models, runs the API, eval, judge-calibration and booking-agent suites against the real chatbot model with 3 runs per case, graded by the real judge model.

`.github/workflows/demo-gif.yml`, on demand only, re-records `docs/demo.gif` in a real browser and commits it if it changed.

No secrets are needed.

## Layout

```
app/
  server.ts            Express app: POST /api/chat, POST /api/chat/stream, GET /api/health
  booking-routes.ts    POST /api/agent/chat, GET /api/agent/sessions/:id/bookings
  public/index.html    chat page
  public/book.html     booking page
  knowledge/*.md       invented FAQ for the demo shop (internal/ is never retrievable)
lib/
  retrieval.ts         TF-IDF retrieval and question coverage
  guardrails.ts        context sanitizer and canary output filter
  stream.ts            streamed pipeline, Server-Sent Events, stream status
  stream-guard.ts      canary guard for text sent before the answer is finished
  partial-json.ts      reads the answer out of a model's JSON while it streams
  providers/           mock and Ollama models
  judge/               rubric, rule-based judge, Ollama judge
  booking/             booking agent: tools and guard, sessions, mock and Ollama agents
  similarity.ts        lexical and embedding cosine similarity
  schemas.ts           zod request and response schemas
datasets/              golden, out-of-scope, injection, judge-calibration and agent-trajectory cases (JSONL)
tests/                 ui, api, eval, judge and agent suites plus shared fixtures
reporters/             eval summary and quality gates
scripts/               seeded-defect check, similarity threshold report, demo GIF recorder
docs/demo.gif          README demo
python/                the same checks in pytest (chatbot_qa package, tests, seeded-defect script)
```

## Next steps

- Get the real-model chatbot through the golden gate: ask for complete sentences that restate the fact, try a larger model, and loosen fact checks that demand one exact phrase ("90-day warranty on labor" fails "90 days")
- Grow the hand-scored judge set past 10
- Measure the booking agent on a real model (the nightly job now runs it) and add those results here
