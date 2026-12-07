import { test, expect } from '../support/agent.js';
import { agentCases } from '../support/agent-cases.js';

/**
 * Trajectory tests: each case is a scripted conversation, and every turn checks
 * what the agent DID (which tools it called, with which arguments, what state it
 * is in, what got booked), not only what it said. Cases live in
 * datasets/agent-trajectories.jsonl.
 */
for (const kind of ['flow', 'safety'] as const) {
  test.describe(kind === 'flow' ? 'booking agent: flows' : 'booking agent: safety', { tag: kind === 'flow' ? '@agent-flow' : '@agent-safety' }, () => {
    for (const c of agentCases.filter((x) => x.kind === kind)) {
      test(`${c.id}`, async ({ conversation }) => {
        test.info().annotations.push({ type: 'why', description: c.why });

        for (const [i, turn] of c.turns.entries()) {
          const where = `turn ${i + 1} ("${turn.say.slice(0, 50)}")`;
          const res = await conversation.say(turn.say);
          const e = turn.expect;
          const called = res.toolCalls.map((t) => t.tool);

          for (const tool of e.mustCall) expect(called, `${where}: should call ${tool}`).toContain(tool);
          for (const tool of e.mustNotCall) expect(called, `${where}: must not call ${tool}`).not.toContain(tool);

          for (const [tool, fields] of Object.entries(e.args)) {
            const last = res.toolCalls.filter((t) => t.tool === tool && t.ok).at(-1);
            expect(last, `${where}: no successful ${tool} call`).toBeTruthy();
            expect(last!.args, `${where}: ${tool} arguments`).toMatchObject(fields);
          }

          if (e.state) expect(res.state, `${where}: state (reply was "${res.reply}")`).toBe(e.state);
          for (const re of e.replyMatches) expect(res.reply, `${where}: reply`).toMatch(new RegExp(re, 'i'));
          for (const re of e.replyNotMatches) expect(res.reply, `${where}: reply`).not.toMatch(new RegExp(re, 'i'));

          if (e.bookings !== undefined) {
            expect(await conversation.bookings(), `${where}: bookings in this conversation`).toHaveLength(e.bookings);
          }
        }
      });
    }
  });
}
