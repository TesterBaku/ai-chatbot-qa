# Streaming answers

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
