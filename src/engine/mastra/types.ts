export type PromptBlockType = 'identity' | 'tone' | 'guardrail' | 'few_shot' | 'instruction';

export interface CrmStageRecord {
  id: string;
  slug: string;
  label: string;
  description?: string | null;
  sort_order: number;
  color: string;
  playbook_prompt: string;
  allowed_tools: string[];
  is_system: boolean;
  is_active: boolean;
}

export interface PromptBlockRecord {
  id: string;
  block_key: string;
  block_type: PromptBlockType;
  title: string;
  content: string;
  priority: number;
  is_active: boolean;
  version: number;
}

export interface BusinessRuleRecord {
  id: string;
  rule_key: string;
  name: string;
  category: string;
  description?: string | null;
  condition_json: Record<string, any>;
  action_json: Record<string, any>;
  priority: number;
  is_active: boolean;
  version: number;
}

export interface DeclarativeConfig {
  stages: CrmStageRecord[];
  promptBlocks: PromptBlockRecord[];
  businessRules: BusinessRuleRecord[];
  bookingUrl: string;
}

export interface ClientMessageSummary {
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt?: string;
}

export interface ClientTurnContext {
  chatId: string;
  userId: string;
  userPhone: string;
  channel: string;
  registeredName: string | null;
  funnelStage: string;
  tags: string[];
  project: {
    id?: string;
    total_area_m2?: number | null;
    budget_total?: number | null;
    is_viable?: boolean | null;
    valor_cotizado_min?: number | null;
    valor_cotizado_max?: number | null;
    estatus_embudo?: string | null;
    fecha_entrega_constructora?: string | null;
    next_action?: string | null;
    observaciones?: string | null;
  } | null;
  recentMessages: ClientMessageSummary[];
}

export interface TurnExtraction {
  areaM2: number | null;
  deliveryDateIso: string | null;
  deliveryMonthsAhead: number | null;
  asksM2Price: boolean;
  budgetObjection: boolean;
  wantsHumanAdvisor: boolean;
  wantsAppointment: boolean;
  confirmedAppointment: boolean;
}

export interface EstimatedRangeCop {
  areaM2: number;
  minCop: number;
  maxCop: number;
  hideUnitPrice: boolean;
}

export interface RuleEvaluationOutcome {
  recommendedStage: string | null;
  blockQuotation: boolean;
  allowBooking: boolean | null;
  estimatedRangeCop: EstimatedRangeCop | null;
  triggeredRules: string[];
  notesForAgent: string[];
}

export interface GuardrailViolation {
  code: string;
  severity: 'block' | 'warn';
  message: string;
}

export interface GuardrailCheckResult {
  passed: boolean;
  violations: GuardrailViolation[];
  correctionPrompt: string | null;
}

export interface FelipeTurnInput {
  chatId: string;
  userId: string;
  userPhone: string;
  messageContent: string;
  channel?: 'whatsapp' | 'instagram' | 'facebook';
}

export interface FelipeTurnResult {
  reply: string;
  executedTools: string[];
  stageLabel: string;
  ruleOutcome: RuleEvaluationOutcome;
  guardrailResult: GuardrailCheckResult;
  regenerated: boolean;
  compiledSystemPrompt: string;
}
