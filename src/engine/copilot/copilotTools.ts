import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { importLegacyModule } from '../legacyBridge.js';
import { loadDeclarativeConfig } from '../mastra/declarativeStore.js';
import { generateCrmLeadsReport } from './analyticsService.js';
import {
  applyDeclarativeChange,
  listConfigVersions,
  previewDeclarativeChange,
  rollbackConfigVersion,
} from './configManager.js';
import type { AdminActorContext, ChangeProposal, CopilotExecutedTool } from './types.js';

export interface CreateCopilotToolsParams {
  adminContext: AdminActorContext;
  executedTools: CopilotExecutedTool[];
  onProposalCreated?: (proposal: ChangeProposal) => void;
}

export function createCopilotTools(params: CreateCopilotToolsParams) {
  const { adminContext, executedTools, onProposalCreated } = params;

  const recordTool = (tool_name: string, args: Record<string, any>, result: any) => {
    executedTools.push({ tool_name, args, result });
  };

  const inspect_current_configuration = createTool({
    id: 'inspect_current_configuration',
    description:
      'Consulta la configuración actual de Felipe y la plataforma (etapas/categorías, bloques de prompt, reglas de negocio, automatizaciones, herramientas personalizadas y link de agenda) para ubicar exactamente qué editar.',
    inputSchema: z.object({
      scope: z
        .enum(['all', 'stages', 'prompt_blocks', 'business_rules', 'automations', 'custom_tools', 'settings'])
        .default('all'),
    }),
    execute: async (input) => {
      const scope = input.scope || 'all';
      const [{ supabaseAdmin }, declarative, sysConfigMod] = await Promise.all([
        importLegacyModule('services/supabase.js'),
        loadDeclarativeConfig(true),
        importLegacyModule('services/systemConfigService.js'),
      ]);

      const result: Record<string, any> = {};

      if (scope === 'all' || scope === 'stages') {
        result.crm_stages = declarative.stages.map((s) => ({
          slug: s.slug,
          label: s.label,
          sort_order: s.sort_order,
          playbook_prompt: s.playbook_prompt,
          allowed_tools: s.allowed_tools,
        }));
      }
      if (scope === 'all' || scope === 'prompt_blocks') {
        result.agent_prompt_blocks = declarative.promptBlocks.map((b) => ({
          block_key: b.block_key,
          block_type: b.block_type,
          title: b.title,
          content: b.content,
          priority: b.priority,
        }));
      }
      if (scope === 'all' || scope === 'business_rules') {
        result.business_rules = declarative.businessRules.map((r) => ({
          rule_key: r.rule_key,
          name: r.name,
          category: r.category,
          condition_json: r.condition_json,
          action_json: r.action_json,
        }));
      }
      if (scope === 'all' || scope === 'automations') {
        const { data: automations } = await supabaseAdmin
          .from('event_automations')
          .select('id, name, event_type, filter_json, steps, is_active')
          .eq('is_active', true);
        result.event_automations = automations || [];
      }
      if (scope === 'all' || scope === 'custom_tools') {
        const { data: tools } = await supabaseAdmin
          .from('custom_tools')
          .select('name, display_name, description, tool_type, is_active')
          .eq('is_active', true);
        result.custom_tools = tools || [];
      }
      if (scope === 'all' || scope === 'settings') {
        result.system_settings = await sysConfigMod.getAllSystemSettings();
      }

      recordTool('inspect_current_configuration', { scope }, { ok: true });
      return result;
    },
  });

  const propose_configuration_change = createTool({
    id: 'propose_configuration_change',
    description:
      'Simula un cambio (crear, actualizar o eliminar) en la configuración declarativa, ejecuta los 12 Evals de seguridad y devuelve un proposalId para pedir confirmación al administrador antes de publicar.',
    inputSchema: z.object({
      entityType: z.enum([
        'crm_stage',
        'prompt_block',
        'business_rule',
        'event_automation',
        'custom_tool',
        'system_setting',
      ]),
      operation: z.enum(['create', 'update', 'delete']),
      changeSummary: z.string().describe('Resumen claro en español de qué cambia'),
      data: z.record(z.any()).describe('Campos de la entidad a crear o modificar'),
    }),
    execute: async (input) => {
      const proposal = await previewDeclarativeChange(input);
      onProposalCreated?.(proposal);
      recordTool('propose_configuration_change', input, {
        proposalId: proposal.proposalId,
        allPassed: proposal.evalReport.allPassed,
        passedCount: proposal.evalReport.passedCount,
        total: proposal.evalReport.total,
      });
      return {
        proposalId: proposal.proposalId,
        entityType: proposal.entityType,
        operation: proposal.operation,
        humanPreview: proposal.humanPreview,
        evalSummary: {
          passed: proposal.evalReport.passedCount,
          total: proposal.evalReport.total,
          allPassed: proposal.evalReport.allPassed,
        },
        warnings: proposal.warnings,
      };
    },
  });

  const confirm_and_apply_proposal = createTool({
    id: 'confirm_and_apply_proposal',
    description:
      'Aplica en producción una propuesta previamente generada con propose_configuration_change después de que el administrador haya confirmado explícitamente.',
    inputSchema: z.object({
      proposalId: z.string().describe('ID de la propuesta pendiente a aplicar'),
    }),
    execute: async (input) => {
      const applied = await applyDeclarativeChange(input.proposalId, adminContext);
      recordTool('confirm_and_apply_proposal', input, {
        applied: true,
        entityId: applied.entityId,
        version: applied.versionRecord.version,
      });
      return {
        applied: true,
        entityId: applied.entityId,
        version: applied.versionRecord.version,
        versionId: applied.versionRecord.id,
        changeSummary: applied.versionRecord.change_summary,
      };
    },
  });

  const list_configuration_versions = createTool({
    id: 'list_configuration_versions',
    description: 'Lista el historial de versiones de cambios realizados en el sistema para poder auditar o hacer rollback.',
    inputSchema: z.object({
      entityType: z
        .enum(['crm_stage', 'prompt_block', 'business_rule', 'event_automation', 'custom_tool', 'system_setting'])
        .optional(),
      limit: z.number().int().min(1).max(50).default(15),
    }),
    execute: async (input) => {
      const versions = await listConfigVersions({
        entityType: input.entityType,
        limit: input.limit,
      });
      recordTool('list_configuration_versions', input, { count: versions.length });
      return versions.map((v) => ({
        versionId: v.id,
        entityType: v.entity_type,
        entityId: v.entity_id,
        version: v.version,
        changeSummary: v.change_summary,
        createdVia: v.created_via,
        createdAt: v.created_at,
      }));
    },
  });

  const rollback_configuration_version = createTool({
    id: 'rollback_configuration_version',
    description: 'Revierte un cambio previo restaurando su estado anterior usando el versionId de config_versions.',
    inputSchema: z.object({
      versionId: z.string().describe('UUID del registro en config_versions a revertir'),
    }),
    execute: async (input) => {
      const res = await rollbackConfigVersion(input.versionId, adminContext);
      recordTool('rollback_configuration_version', input, {
        rolledBack: true,
        newVersion: res.versionRecord.version,
      });
      return {
        rolledBack: true,
        newVersion: res.versionRecord.version,
        summary: res.versionRecord.change_summary,
      };
    },
  });

  const generate_crm_leads_report = createTool({
    id: 'generate_crm_leads_report',
    description:
      'Genera informes analíticos de leads/clientes del CRM filtrando por etapa (ej. "8 - Agendado"), días hacia atrás (ej. 30 para último mes), fechas o canal.',
    inputSchema: z.object({
      stage: z.string().optional().describe('Etapa exacta del CRM, ej: "8 - Agendado"'),
      daysBack: z.number().int().min(1).max(365).default(30),
      channel: z.enum(['whatsapp', 'instagram', 'facebook']).optional(),
      limit: z.number().int().min(1).max(200).default(50),
    }),
    execute: async (input) => {
      const report = await generateCrmLeadsReport(input);
      recordTool('generate_crm_leads_report', input, { totalLeads: report.summary.totalLeads });
      return report;
    },
  });

  const manage_whatsapp_templates = createTool({
    id: 'manage_whatsapp_templates',
    description: 'Lista o crea y envía a aprobación plantillas de WhatsApp en Twilio/Meta.',
    inputSchema: z.object({
      action: z.enum(['list', 'create']),
      friendlyName: z.string().optional(),
      category: z.enum(['UTILITY', 'MARKETING', 'AUTHENTICATION']).optional(),
      body: z.string().optional(),
      variables: z.array(z.string()).optional(),
      variableSamples: z.record(z.string()).optional(),
    }),
    execute: async (input) => {
      const { twilioContentService } = await importLegacyModule('services/twilioContentService.js');
      if (input.action === 'list') {
        const list = await twilioContentService.listTemplates();
        recordTool('manage_whatsapp_templates', input, { count: Array.isArray(list) ? list.length : 0 });
        return { templates: list };
      }
      if (!input.friendlyName || !input.body) {
        throw new Error('friendlyName y body son obligatorios para crear una plantilla.');
      }
      const created = await twilioContentService.createAndSubmitTemplate({
        friendlyName: input.friendlyName,
        category: input.category || 'UTILITY',
        language: 'es',
        body: input.body,
        variables: input.variables || [],
        variableSamples: input.variableSamples || {},
      });
      recordTool('manage_whatsapp_templates', input, { created: true });
      return created;
    },
  });

  return {
    inspect_current_configuration,
    propose_configuration_change,
    confirm_and_apply_proposal,
    list_configuration_versions,
    rollback_configuration_version,
    generate_crm_leads_report,
    manage_whatsapp_templates,
  };
}
