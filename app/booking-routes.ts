import type { Express, Request, Response } from 'express';
import { AgentInputError, agentProviderName, bookingTurn, bookingsFor } from '../lib/booking/agent.js';
import { AgentRequestSchema } from '../lib/booking/schemas.js';

/** The "book a visit" agent: POST /api/agent/chat, and a session's bookings for checking. */
export function registerBookingRoutes(app: Express) {
  app.get('/api/agent/health', (_req, res) => {
    res.json({ status: 'ok', provider: agentProviderName() });
  });

  app.post('/api/agent/chat', async (req: Request, res: Response) => {
    const parsed = AgentRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid request.' });
      return;
    }
    try {
      res.json(await bookingTurn(parsed.data.sessionId, parsed.data.message));
    } catch (err) {
      if (err instanceof AgentInputError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('booking agent failed:', err instanceof Error ? err.message : err);
      res.status(503).json({ error: 'The booking assistant is unavailable right now. Please try again in a minute.' });
    }
  });

  app.get('/api/agent/sessions/:id/bookings', (req: Request, res: Response) => {
    const bookings = bookingsFor(String(req.params.id));
    if (!bookings) {
      res.status(404).json({ error: 'No such booking conversation.' });
      return;
    }
    res.json({ bookings });
  });
}
