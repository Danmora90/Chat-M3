export type MessagingChannel = 'whatsapp' | 'instagram' | 'facebook';

export interface DebouncedMessagePayload {
  messageContent: string;
  receivedAtIso: string;
}

export interface ChatDebounceInput {
  chatId: string;
  userPhone: string;
  userId: string;
  channel?: MessagingChannel;
  initialMessage?: DebouncedMessagePayload;
  delayMs: number;
}

export interface ChatDebounceResult {
  status: 'completed' | 'cancelled_human_handoff' | 'skipped_paused_or_human' | 'empty_response';
  messageCount: number;
  reason?: string;
}

export interface ChatDebounceState {
  chatId: string;
  bufferedMessages: DebouncedMessagePayload[];
  isPaused: boolean;
  pauseReason?: string;
  startedAtIso: string;
}

export interface ProcessBufferedChatTurnInput {
  chatId: string;
  userPhone: string;
  userId: string;
  channel: MessagingChannel;
  combinedMessage: string;
  messageCount: number;
  startedAtIso: string;
}

export interface ProcessBufferedChatTurnResult {
  status: 'completed' | 'skipped_paused_or_human' | 'empty_response';
  reason?: string;
}

export type AutomationDelayUnit = 'seconds' | 'minutes' | 'hours' | 'days';

export type AutomationConditionType = 'if_no_reply' | 'always';

export type AutomationActionType =
  | 'send_template'
  | 'notify_admin'
  | 'http_webhook'
  | 'update_stage'
  | 'send_email';

export interface EventAutomationStep {
  delay_value?: number;
  delay_unit?: AutomationDelayUnit;
  condition_type?: AutomationConditionType;
  condition?: AutomationConditionType;
  action_type: AutomationActionType;
  action_payload?: Record<string, any>;
  // Campos planos heredados de automation_flows
  template_sid?: string;
  variables?: Record<string, any>;
  target_phones?: string[];
  message?: string;
  notify_mode?: string;
  url?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: Record<string, any>;
  stage?: string;
}

export interface EventAutomationInput {
  automationId: string;
  automationName: string;
  eventType: string;
  chatId: string;
  payload?: Record<string, any>;
  steps: EventAutomationStep[];
}

export interface EventAutomationProgress {
  automationId: string;
  chatId: string;
  currentStepIndex: number;
  totalSteps: number;
  customerReplied: boolean;
  cancelled: boolean;
  status: 'running' | 'completed' | 'stopped_customer_replied' | 'cancelled';
}
