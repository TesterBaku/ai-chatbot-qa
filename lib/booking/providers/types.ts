import type { Session } from '../session.js';
import type { ToolCallRecord } from '../tools.js';

/** Runs a tool for this turn and records it in the turn's trace. */
export type ToolRunner = (tool: string, args: unknown) => ToolCallRecord;

export interface AgentProvider {
  name: 'mock' | 'ollama';
  /** Handles one customer message: may call tools any number of times, then returns the reply text. */
  respond(session: Session, message: string, runTool: ToolRunner): Promise<string>;
}
