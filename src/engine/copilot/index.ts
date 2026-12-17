export {
  createCopilotAgent,
  runCopilotTurn,
  getCopilotSessionMessages,
  clearCopilotSession,
  COPILOT_GUIDED_INSTRUCTIONS,
} from './copilotAgent.js';

export {
  previewDeclarativeChange,
  applyDeclarativeChange,
  rollbackConfigVersion,
  listConfigVersions,
  getPendingProposal,
  rejectPendingProposal,
} from './configManager.js';

export { generateCrmLeadsReport } from './analyticsService.js';
export { DeclarativeChangeSchema } from './schemas.js';
export type * from './types.js';
