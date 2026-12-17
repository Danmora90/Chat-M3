import type { DeclarativeConfig } from '../mastra/types.js';

export type DeclarativeEntityType =
  | 'crm_stage'
  | 'prompt_block'
  | 'business_rule'
  | 'event_automation'
  | 'custom_tool'
  | 'system_setting';

export type ChangeOperation = 'create' | 'update' | 'delete';

export interface AdminActorContext {
  adminId?: string | null;
  adminEmail?: string | null;
  adminPhone?: string | null;
  source?: 'web' | 'whatsapp' | 'system';
}

export interface EvalRunSummary {
  total: number;
  passedCount: number;
  failedCount: number;
  allPassed: boolean;
  results: Array<{
    id: string;
    name: string;
    passed: boolean;
    detail: string;
  }>;
}

export interface ChangeProposal {
  proposalId: string;
  entityType: DeclarativeEntityType;
  operation: ChangeOperation;
  entityKeyOrId: string;
  changeSummary: string;
  humanPreview: string;
  snapshotBefore: Record<string, any> | null;
  snapshotAfter: Record<string, any> | null;
  evalReport: EvalRunSummary;
  warnings: string[];
  payload: Record<string, any>;
  createdAtIso: string;
  expiresAtMs: number;
}

export interface ConfigVersionRecord {
  id: string;
  entity_type: DeclarativeEntityType;
  entity_id: string;
  version: number;
  snapshot_before: Record<string, any> | null;
  snapshot_after: Record<string, any>;
  change_summary: string;
  eval_report: EvalRunSummary | null;
  created_by: string | null;
  created_via: 'manual' | 'copilot' | 'migration' | 'rollback';
  created_at: string;
}

export interface CopilotExecutedTool {
  tool_name: string;
  args: Record<string, any>;
  result: any;
}

export interface CopilotChatResult {
  reply: string;
  executedTools: CopilotExecutedTool[];
  sessionId: string;
  pendingProposal: ChangeProposal | null;
}

export interface SimulatedConfigHolder {
  simulatedConfig: DeclarativeConfig;
}
