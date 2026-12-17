import { Mastra } from '@mastra/core';
import { createCopilotAgent } from '../copilot/copilotAgent.js';
import { createFelipeAgent } from './felipeAgent.js';

export const felipeDefaultAgent = createFelipeAgent({
  instructions:
    'Eres Felipe, arquitecto asesor de Mas3. Este agente base se configura dinámicamente por turno desde Supabase.',
});

export const copilotDefaultAgent = createCopilotAgent();

export const mastra = new Mastra({
  agents: {
    felipe: felipeDefaultAgent,
    copilot: copilotDefaultAgent,
  },
});

export { runFelipeTurn, createFelipeAgent } from './felipeAgent.js';
export { compileLayeredSystemPrompt, buildColombiaCalendarTable, resolveStageForContext } from './promptCompiler.js';
export { evaluateBusinessRules, extractDeterministicSignals, TurnExtractionSchema } from './rulesEngine.js';
export { validateAgentResponse } from './outputGuardrail.js';
export { loadDeclarativeConfig, loadClientTurnContext, invalidateDeclarativeCache } from './declarativeStore.js';
export { runDeclarativeEvalSuite, FELIPE_EVAL_SCENARIOS } from './evals/felipeEvals.js';
export type * from './types.js';
