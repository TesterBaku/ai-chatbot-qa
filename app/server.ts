import express, { type NextFunction, type Request, type Response } from 'express';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerQuestion } from '../lib/chat.js';
import { activeFault, providerName } from '../lib/config.js';
import { ChatRequestSchema } from '../lib/schemas.js';
import { registerBookingRoutes } from './booking-routes.js';
import { getRecord, openRecord, streamAnswer } from '../lib/stream.js';
import { randomUUID } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const app = express();

app.use(express.json({ limit: '10kb' }));
app.use(express.static(join(here, 'public')));

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', provider: providerName() });
});

app.post('/api/chat', async (req: Request, res: Response) => {
  const parsed = ChatRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid request.' });
    return;
  }
  try {
    res.json(await answerQuestion(parsed.data.message));
  } catch (err) {
    console.error('chat failed:', err instanceof Error ? err.message : err);
    res.status(503).json({ error: 'The assistant is unavailable right now. Please try again in a minute.' });
  }
});

registerBookingRoutes(app);
// Same answer, streamed as Server-Sent Events. See lib/schemas.ts for the event format.
app.post('/api/chat/stream', async (req: Request, res: Response) => {
  const parsed = ChatRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid request.' });
    return;
  }
  const id = randomUUID();
  const record = openRecord(id);
  const disconnected = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) disconnected.abort();
  });
  res.status(200).set({
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.flushHeaders();

  record.state = await streamAnswer(
    parsed.data.message,
    (e) => {
      if (e.event === 'token') record.chunksSent++;
      if (!res.writableEnded && !res.destroyed) res.write(`event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`);
    },
    { id, signal: disconnected.signal },
  );
  if (!res.writableEnded && !res.destroyed) res.end();
});

// What became of a recent stream: streaming, done, aborted (client left) or error.
app.get('/api/chat/stream/:id', (req: Request, res: Response) => {
  const record = getRecord(String(req.params.id));
  if (!record) {
    res.status(404).json({ error: 'No such stream.' });
    return;
  }
  res.json(record);
});

// Malformed JSON and other request errors get a clean 400, never a stack trace.
app.use((err: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
  res.status(err.status && err.status < 500 ? err.status : 400).json({ error: 'Invalid request body.' });
});

const port = Number(process.env.PORT ?? 3100);
app.listen(port, () => {
  const fault = activeFault();
  console.log(`Chatbot on http://localhost:${port} (provider: ${providerName()}${fault !== 'none' ? `, FAULT: ${fault}` : ''})`);
});
