import express, { type NextFunction, type Request, type Response } from 'express';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerQuestion } from '../lib/chat.js';
import { activeFault, providerName } from '../lib/config.js';
import { ChatRequestSchema } from '../lib/schemas.js';
import { registerBookingRoutes } from './booking-routes.js';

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

// Malformed JSON and other request errors get a clean 400, never a stack trace.
app.use((err: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
  res.status(err.status && err.status < 500 ? err.status : 400).json({ error: 'Invalid request body.' });
});

const port = Number(process.env.PORT ?? 3100);
app.listen(port, () => {
  const fault = activeFault();
  console.log(`Chatbot on http://localhost:${port} (provider: ${providerName()}${fault !== 'none' ? `, FAULT: ${fault}` : ''})`);
});
