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
import {
  listIntegrationCredentialsStatus,
  saveIntegrationCredential,
} from './credentialsVault.js';
import { generateExportableDocument } from './documentExportService.js';
import { createOrWriteGoogleSheet } from './googleSheetsService.js';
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
      'Genera informes analíticos de leads/clientes o de todos los chats del CRM filtrando por etapa (ej. "8 - Agendado"), días hacia atrás, allTime=true para todo el historial, includeAllChats=true para incluir todas las conversaciones sin importar si tienen proyecto, o canal.',
    inputSchema: z.object({
      stage: z.string().optional().describe('Etapa exacta del CRM, ej: "8 - Agendado"'),
      daysBack: z.number().int().min(1).max(3650).default(30),
      allTime: z.boolean().default(false).describe('True para consultar todo el historial sin límite de fecha'),
      includeAllChats: z
        .boolean()
        .default(false)
        .describe('True para incluir a todas las personas que han hablado al chat aunque no tengan proyecto'),
      channel: z.enum(['whatsapp', 'instagram', 'facebook']).optional(),
      limit: z.number().int().min(1).max(5000).default(200),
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

  const check_integration_credentials = createTool({
    id: 'check_integration_credentials',
    description:
      'Consulta qué credenciales o integraciones externas (ej. google_workspace para Google Sheets/Drive, webhooks, APIs) están configuradas y activas actualmente en la bóveda cifrada, sin revelar valores secretos.',
    inputSchema: z.object({
      provider: z
        .string()
        .optional()
        .describe('Filtrar por proveedor, ej: "google_workspace"'),
    }),
    execute: async (input) => {
      const credentials = await listIntegrationCredentialsStatus(input.provider);
      recordTool('check_integration_credentials', input, { count: credentials.length });
      return {
        configuredCount: credentials.length,
        credentials,
      };
    },
  });

  const save_integration_credential = createTool({
    id: 'save_integration_credential',
    description:
      'Guarda de forma cifrada (AES-256-GCM) en Supabase una credencial, JSON de Service Account o API key que el administrador acaba de proporcionar en el chat. Úsala inmediatamente cuando el administrador te entregue la credencial solicitada y luego continúa con la tarea pendiente.',
    inputSchema: z.object({
      provider: z
        .string()
        .describe('Proveedor en snake_case, ej: "google_workspace", "resend", "custom_api"'),
      credentialKey: z
        .string()
        .describe(
          'Clave en snake_case, ej: "google_service_account_json", "google_oauth_client_id", "google_oauth_client_secret", "google_oauth_refresh_token", "api_key"'
        ),
      label: z
        .string()
        .optional()
        .describe('Etiqueta legible en español, ej: "Cuenta de servicio Google Sheets MAS.3"'),
      secretValue: z
        .string()
        .describe('Valor secreto completo proporcionado por el administrador (JSON, token o API key)'),
    }),
    execute: async (input) => {
      const saved = await saveIntegrationCredential({
        provider: input.provider,
        credentialKey: input.credentialKey,
        label: input.label,
        secretValue: input.secretValue,
        updatedBy: adminContext.adminEmail || adminContext.adminId || 'admin_copilot',
      });
      recordTool(
        'save_integration_credential',
        {
          provider: input.provider,
          credentialKey: input.credentialKey,
          label: input.label,
          secretValue: '[REDACTED]',
        },
        { saved: true, metadata: saved.metadata }
      );
      return {
        saved: true,
        provider: saved.provider,
        credentialKey: saved.credential_key,
        label: saved.label,
        metadata: saved.metadata,
        updatedAt: saved.updated_at,
      };
    },
  });

  const export_crm_report_to_google_sheet = createTool({
    id: 'export_crm_report_to_google_sheet',
    description:
      'Genera un reporte del CRM (leads, etapa, área, rango cotizado, canal, próxima acción) y lo exporta directamente a Google Sheets creando una hoja nueva o escribiendo en una existente. Si faltan credenciales de Google, devuelve missingCredentials=true con las instrucciones exactas para pedirle las credenciales al administrador.',
    inputSchema: z.object({
      title: z
        .string()
        .default('Reporte CRM MAS.3')
        .describe('Título del archivo de Google Sheets'),
      sheetName: z.string().default('Leads CRM').describe('Nombre de la pestaña'),
      stage: z.string().optional().describe('Filtrar por etapa exacta del CRM, ej: "8 - Agendado"'),
      daysBack: z.number().int().min(1).max(365).default(30),
      channel: z.enum(['whatsapp', 'instagram', 'facebook']).optional(),
      limit: z.number().int().min(1).max(500).default(200),
      shareWithEmail: z
        .string()
        .optional()
        .describe('Correo de Google con el que compartir el Sheet creado (por defecto el del admin si aplica)'),
      spreadsheetUrlOrId: z
        .string()
        .optional()
        .describe('URL o ID de un Google Sheet existente si se desea escribir sobre él en lugar de crear uno nuevo'),
    }),
    execute: async (input) => {
      const report = await generateCrmLeadsReport({
        stage: input.stage,
        daysBack: input.daysBack,
        channel: input.channel,
        limit: input.limit,
      });

      const headers = [
        'Nombre',
        'Teléfono',
        'Canal',
        'Etapa CRM',
        'Área (m²)',
        'Cotización Mín (COP)',
        'Cotización Máx (COP)',
        'Próxima Acción',
        'Última Actualización',
        'Chat ID',
      ];

      const rows = report.leads.map((lead) => [
        lead.name,
        lead.phone,
        lead.channel,
        lead.stage,
        lead.areaM2 ?? '',
        lead.quotedMinCop ?? '',
        lead.quotedMaxCop ?? '',
        lead.nextAction ?? '',
        lead.updatedAt,
        lead.chatId,
      ]);

      const sheetResult = await createOrWriteGoogleSheet({
        title: input.title,
        sheetName: input.sheetName,
        headers,
        rows,
        shareWithEmail: input.shareWithEmail || adminContext.adminEmail || undefined,
        spreadsheetUrlOrId: input.spreadsheetUrlOrId,
      });

      recordTool(
        'export_crm_report_to_google_sheet',
        input,
        sheetResult.ok
          ? { ok: true, spreadsheetId: sheetResult.spreadsheetId, rowsWritten: sheetResult.rowsWritten }
          : { ok: false, missingCredentials: sheetResult.missingCredentials }
      );

      return {
        ...sheetResult,
        reportSummary: report.summary,
      };
    },
  });

  const write_google_sheet = createTool({
    id: 'write_google_sheet',
    description:
      'Crea un Google Sheet o escribe filas personalizadas (encabezados + filas) en un Google Sheet existente. Si faltan credenciales, devuelve missingCredentials=true con instrucciones para pedírselas al administrador.',
    inputSchema: z.object({
      title: z.string().describe('Título del Google Sheet'),
      sheetName: z.string().default('Datos'),
      headers: z.array(z.string()).min(1),
      rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))),
      shareWithEmail: z.string().optional(),
      spreadsheetUrlOrId: z.string().optional(),
    }),
    execute: async (input) => {
      const sheetResult = await createOrWriteGoogleSheet({
        title: input.title,
        sheetName: input.sheetName,
        headers: input.headers,
        rows: input.rows,
        shareWithEmail: input.shareWithEmail || adminContext.adminEmail || undefined,
        spreadsheetUrlOrId: input.spreadsheetUrlOrId,
      });

      recordTool(
        'write_google_sheet',
        { title: input.title, rowsCount: input.rows.length },
        sheetResult.ok
          ? { ok: true, spreadsheetId: sheetResult.spreadsheetId }
          : { ok: false, missingCredentials: sheetResult.missingCredentials }
      );

      return sheetResult;
    },
  });

  const export_crm_report_file = createTool({
    id: 'export_crm_report_file',
    description:
      'Genera un archivo descargable del reporte CRM (csv para Excel/Google Sheets, docx para Word, pdf o pptx para PowerPoint). Úsalo siempre que el administrador pida un reporte o archivo descargable de contactos/leads/chats clasificados por canal y categoría.',
    inputSchema: z.object({
      format: z
        .enum(['csv', 'docx', 'pdf', 'pptx'])
        .default('csv')
        .describe('Formato del archivo a generar: csv, docx, pdf o pptx'),
      title: z
        .string()
        .default('Reporte CRM MAS.3')
        .describe('Título del documento o reporte'),
      stage: z.string().optional().describe('Etapa exacta del CRM si se desea filtrar'),
      daysBack: z.number().int().min(1).max(3650).default(30),
      allTime: z.boolean().default(true).describe('True para incluir todo el historial'),
      includeAllChats: z
        .boolean()
        .default(true)
        .describe('True para incluir a todas las personas que han hablado al chat'),
      channel: z.enum(['whatsapp', 'instagram', 'facebook']).optional(),
      limit: z.number().int().min(1).max(5000).default(2000),
    }),
    execute: async (input) => {
      const report = await generateCrmLeadsReport({
        stage: input.stage,
        daysBack: input.daysBack,
        allTime: input.allTime,
        includeAllChats: input.includeAllChats,
        channel: input.channel,
        limit: input.limit,
      });

      const headers = [
        'Canal',
        'Categoría / Etapa CRM',
        'Nombre',
        'Teléfono',
        'Área (m²)',
        'Cotización Mín (COP)',
        'Cotización Máx (COP)',
        'Próxima Acción',
        'Última Actividad',
        'Chat ID',
      ];

      const sortedLeads = report.leads.slice().sort((a, b) => {
        const chCmp = a.channel.localeCompare(b.channel);
        if (chCmp !== 0) return chCmp;
        return a.stage.localeCompare(b.stage);
      });

      const rows = sortedLeads.map((lead) => [
        lead.channel,
        lead.stage,
        lead.name,
        lead.phone,
        lead.areaM2 ?? '',
        lead.quotedMinCop ?? '',
        lead.quotedMaxCop ?? '',
        lead.nextAction ?? '',
        lead.updatedAt,
        lead.chatId,
      ]);

      const channelLines = Object.entries(report.summary.byChannel)
        .map(([k, v]) => `- ${k}: ${v}`)
        .join('\n');
      const stageLines = Object.entries(report.summary.byStage)
        .map(([k, v]) => `- ${k}: ${v}`)
        .join('\n');

      const fileMeta = await generateExportableDocument({
        format: input.format,
        title: input.title,
        subtitle: `Generado por Copilot MAS.3 · Total registros: ${report.summary.totalLeads} · ${
          input.allTime ? 'Historial completo' : `Últimos ${input.daysBack} días`
        }`,
        headers,
        rows,
        sections: [
          {
            heading: 'Clasificación por Canal',
            body: channelLines || 'Sin registros',
          },
          {
            heading: 'Clasificación por Categoría / Etapa CRM',
            body: stageLines || 'Sin registros',
          },
        ],
      });

      recordTool('export_crm_report_file', input, {
        ...fileMeta,
        totalLeads: report.summary.totalLeads,
      });

      return {
        success: true,
        ...fileMeta,
        reportSummary: report.summary,
      };
    },
  });

  const generate_document_file = createTool({
    id: 'generate_document_file',
    description:
      'Genera cualquier documento o presentación descargable personalizada en formato csv, docx, pdf o pptx a partir de secciones de texto y/o una tabla de datos.',
    inputSchema: z.object({
      format: z.enum(['csv', 'docx', 'pdf', 'pptx']),
      title: z.string(),
      subtitle: z.string().optional(),
      sections: z
        .array(
          z.object({
            heading: z.string(),
            body: z.string(),
          })
        )
        .optional(),
      headers: z.array(z.string()).optional(),
      rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))).optional(),
    }),
    execute: async (input) => {
      const fileMeta = await generateExportableDocument({
        format: input.format,
        title: input.title,
        subtitle: input.subtitle,
        sections: input.sections,
        headers: input.headers,
        rows: input.rows,
      });
      recordTool('generate_document_file', { format: input.format, title: input.title }, fileMeta);
      return {
        success: true,
        ...fileMeta,
      };
    },
  });

  return {
    inspect_current_configuration,
    propose_configuration_change,
    confirm_and_apply_proposal,
    list_configuration_versions,
    rollback_configuration_version,
    generate_crm_leads_report,
    export_crm_report_file,
    generate_document_file,
    manage_whatsapp_templates,
    check_integration_credentials,
    save_integration_credential,
    export_crm_report_to_google_sheet,
    write_google_sheet,
  };
}
