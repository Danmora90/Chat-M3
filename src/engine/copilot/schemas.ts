import { z } from 'zod';

export const CrmStageDataSchema = z.object({
  slug: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9_]+$/, 'El slug debe ser snake_case en minúsculas'),
  label: z.string().min(2).max(100),
  description: z.string().max(500).optional(),
  sort_order: z.number().int().min(0).max(999).default(50),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#64748b'),
  playbook_prompt: z.string().min(5),
  allowed_tools: z.array(z.string()).default([]),
  is_active: z.boolean().default(true),
});

export const PromptBlockDataSchema = z.object({
  block_key: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9_]+$/, 'block_key debe ser snake_case en minúsculas'),
  block_type: z.enum(['identity', 'tone', 'guardrail', 'few_shot', 'instruction']),
  title: z.string().min(2).max(120),
  content: z.string().min(3),
  priority: z.number().int().min(1).max(999).default(100),
  is_active: z.boolean().default(true),
});

export const BusinessRuleDataSchema = z.object({
  rule_key: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9_]+$/, 'rule_key debe ser snake_case en minúsculas'),
  name: z.string().min(2).max(120),
  category: z.string().min(2).max(80).default('general'),
  description: z.string().max(500).optional(),
  condition_json: z.record(z.any()).default({}),
  action_json: z.record(z.any()).default({}),
  priority: z.number().int().min(1).max(999).default(100),
  is_active: z.boolean().default(true),
});

export const EventAutomationStepSchema = z.object({
  delay_value: z.number().min(0).default(0),
  delay_unit: z.enum(['seconds', 'minutes', 'hours', 'days']).default('minutes'),
  condition_type: z.enum(['if_no_reply', 'always']).default('if_no_reply'),
  action_type: z.enum(['send_template', 'notify_admin', 'http_webhook', 'update_stage', 'send_email']),
  action_payload: z.record(z.any()).default({}),
});

export const EventAutomationDataSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(2).max(120),
  description: z.string().max(500).optional(),
  event_type: z.enum([
    'stage.changed',
    'appointment.scheduled',
    'chat.inactivity',
    'lead.created',
    'payment.received',
    'custom',
  ]),
  filter_json: z.record(z.any()).default({}),
  steps: z.array(EventAutomationStepSchema).min(1),
  is_active: z.boolean().default(true),
});

export const CustomToolParamSchema = z.object({
  name: z.string().min(1),
  type: z.enum(['string', 'number', 'integer', 'float', 'boolean', 'enum']).default('string'),
  description: z.string().default(''),
  required: z.boolean().default(false),
  enum_values: z.array(z.string()).optional(),
});

export const CustomToolDataSchema = z.object({
  name: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9_]+$/, 'El nombre de la herramienta debe ser snake_case en minúsculas'),
  display_name: z.string().min(2).max(120),
  description: z.string().min(5),
  tool_type: z.enum(['http_request', 'database_action']),
  parameters: z.array(CustomToolParamSchema).default([]),
  execution_config: z.record(z.any()).default({}),
  is_active: z.boolean().default(true),
});

export const SystemSettingDataSchema = z.object({
  key: z.enum([
    'booking_schedule_url',
    'human_handoff_notification_numbers',
    'human_handoff_template_sid',
  ]),
  value: z.string(),
});

export const DeclarativeChangeSchema = z.discriminatedUnion('entityType', [
  z.object({
    entityType: z.literal('crm_stage'),
    operation: z.enum(['create', 'update', 'delete']),
    changeSummary: z.string().min(3),
    data: CrmStageDataSchema.partial().extend({
      slug: z.string().min(2).max(64),
    }),
  }),
  z.object({
    entityType: z.literal('prompt_block'),
    operation: z.enum(['create', 'update', 'delete']),
    changeSummary: z.string().min(3),
    data: PromptBlockDataSchema.partial().extend({
      block_key: z.string().min(2).max(64),
    }),
  }),
  z.object({
    entityType: z.literal('business_rule'),
    operation: z.enum(['create', 'update', 'delete']),
    changeSummary: z.string().min(3),
    data: BusinessRuleDataSchema.partial().extend({
      rule_key: z.string().min(2).max(64),
    }),
  }),
  z.object({
    entityType: z.literal('event_automation'),
    operation: z.enum(['create', 'update', 'delete']),
    changeSummary: z.string().min(3),
    data: EventAutomationDataSchema.partial().extend({
      name: z.string().min(2).max(120).optional(),
      id: z.string().optional(),
    }),
  }),
  z.object({
    entityType: z.literal('custom_tool'),
    operation: z.enum(['create', 'update', 'delete']),
    changeSummary: z.string().min(3),
    data: CustomToolDataSchema.partial().extend({
      name: z.string().min(2).max(64),
    }),
  }),
  z.object({
    entityType: z.literal('system_setting'),
    operation: z.enum(['update']),
    changeSummary: z.string().min(3),
    data: SystemSettingDataSchema,
  }),
]);

export type DeclarativeChangeInput = z.infer<typeof DeclarativeChangeSchema>;
