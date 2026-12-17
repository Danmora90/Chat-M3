import axios from 'axios';
import { importLegacyModule } from '../../legacyBridge.js';
import type { EventAutomationStep } from '../types.js';

export interface AutomationActivitiesDeps {
  supabaseAdmin: any;
  sendWhatsAppTemplate: (
    to: string,
    contentSid: string,
    contentVariables?: Record<string, string>
  ) => Promise<{ sid?: string }>;
  sendWhatsAppMessage: (to: string, message: string, mediaUrl?: string | null) => Promise<{ sid?: string }>;
  saveMessage: (
    chatId: string,
    userId: string,
    role: string,
    content: string,
    metadata?: Record<string, any>,
    messageSid?: string | null
  ) => Promise<any>;
  updateAgentMemory: (chatId: string, messages: any, extraState?: Record<string, any>) => Promise<void>;
  httpClient: typeof axios;
  logger: {
    info: (msg: string, meta?: Record<string, any>) => void;
    warn: (msg: string, meta?: Record<string, any>) => void;
    error: (msg: string, meta?: Record<string, any>) => void;
  };
}

let defaultDepsPromise: Promise<AutomationActivitiesDeps> | null = null;

async function getDefaultDeps(): Promise<AutomationActivitiesDeps> {
  if (!defaultDepsPromise) {
    defaultDepsPromise = (async () => {
      const [supabaseMod, twilioMod, graphMod, loggerMod] = await Promise.all([
        importLegacyModule('services/supabase.js'),
        importLegacyModule('services/twilio.js'),
        importLegacyModule('agent/graph.js'),
        importLegacyModule('middleware/logger.js'),
      ]);

      return {
        supabaseAdmin: supabaseMod.supabaseAdmin,
        sendWhatsAppTemplate: twilioMod.sendWhatsAppTemplate,
        sendWhatsAppMessage: twilioMod.sendWhatsAppMessage,
        saveMessage: supabaseMod.saveMessage,
        updateAgentMemory: graphMod.updateAgentMemory,
        httpClient: axios,
        logger: loggerMod.logger,
      };
    })();
  }
  return defaultDepsPromise;
}

function resolveTemplateVars(
  rawVariables: Record<string, any> = {},
  chat: Record<string, any> = {},
  project: Record<string, any> | null = null
): Record<string, string> {
  const resolved: Record<string, string> = {};
  const user = chat.users || {};

  let customerName = String(user.display_name || '').trim();
  if (
    !customerName ||
    customerName.toLowerCase().includes('whatsapp user') ||
    customerName.toLowerCase().includes('cliente whatsapp')
  ) {
    customerName = 'Cliente';
  }
  const customerPhone = String(user.phone_number || '');

  const fechaActual = new Intl.DateTimeFormat('es-CO', {
    timeZone: 'America/Bogota',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date());

  const meetLink = project?.meet_link || project?.meeting_link || process.env.CALENDAR_BOOKING_URL || '';
  const fechaCita = project?.fecha_next_action ? String(project.fecha_next_action) : 'los próximos días';

  let cotizacion = 'según alcance y m²';
  if (project?.valor_cotizado_min && project?.valor_cotizado_max) {
    cotizacion = `$${Number(project.valor_cotizado_min).toLocaleString('es-CO')} - $${Number(project.valor_cotizado_max).toLocaleString('es-CO')} COP`;
  } else if (project?.budget_total) {
    cotizacion = `$${Number(project.budget_total).toLocaleString('es-CO')} COP`;
  }

  for (const [key, rawVal] of Object.entries(rawVariables)) {
    if (rawVal === undefined || rawVal === null) continue;
    const replaced = String(rawVal)
      .replace(/\{\{\s*(nombre|customer_name|name|cliente)\s*\}\}/gi, customerName)
      .replace(/\{\{\s*(telefono|customer_phone|phone|celular)\s*\}\}/gi, customerPhone)
      .replace(/\{\{\s*(fecha|fecha_actual|date|hoy)\s*\}\}/gi, fechaActual)
      .replace(/\{\{\s*(link_reunion|link_agendamiento|link|reunion|agendamiento)\s*\}\}/gi, meetLink || 'nuestro canal')
      .replace(/\{\{\s*(fecha_cita|cita)\s*\}\}/gi, fechaCita)
      .replace(/\{\{\s*(cotizacion|cotización|presupuesto|valor_remodelacion|valor_remodelación)\s*\}\}/gi, cotizacion)
      .trim();

    resolved[key] = replaced || (key === '1' ? customerName : '-');
  }

  if (!resolved['1']) {
    resolved['1'] = customerName;
  }
  return resolved;
}

export function createAutomationActivities(customDeps?: Partial<AutomationActivitiesDeps>) {
  async function resolveDeps(): Promise<AutomationActivitiesDeps> {
    if (
      customDeps &&
      customDeps.supabaseAdmin &&
      customDeps.sendWhatsAppTemplate &&
      customDeps.sendWhatsAppMessage &&
      customDeps.saveMessage &&
      customDeps.updateAgentMemory &&
      customDeps.httpClient &&
      customDeps.logger
    ) {
      return customDeps as AutomationActivitiesDeps;
    }
    const base = await getDefaultDeps();
    return { ...base, ...customDeps };
  }

  return {
    async sendWhatsAppTemplateActivity(input: {
      chatId: string;
      automationName: string;
      step: EventAutomationStep;
    }): Promise<{ status: string; messageSid?: string }> {
      const deps = await resolveDeps();
      const { chatId, automationName, step } = input;
      const payload = step.action_payload || step;

      const { data: chat, error } = await deps.supabaseAdmin
        .from('chats')
        .select('id, user_id, funnel_stage, is_ai_paused, users (id, phone_number, display_name)')
        .eq('id', chatId)
        .maybeSingle();

      if (error || !chat || !chat.users?.phone_number) {
        deps.logger.warn('Temporal Automation: Chat or phone missing for template', { chatId });
        return { status: 'skipped_missing_phone' };
      }

      const { data: project } = await deps.supabaseAdmin
        .from('projects')
        .select('*')
        .eq('chat_id', chatId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      const templateSid = payload.template_sid;
      if (!templateSid) {
        deps.logger.warn('Temporal Automation: template_sid missing in step', { chatId, automationName });
        return { status: 'skipped_missing_template_sid' };
      }

      const variables = resolveTemplateVars(payload.variables || {}, chat, project);
      const sendRes = await deps.sendWhatsAppTemplate(chat.users.phone_number, templateSid, variables);

      const { data: tplRow } = await deps.supabaseAdmin
        .from('whatsapp_templates')
        .select('body, friendly_name')
        .eq('content_sid', templateSid)
        .maybeSingle();

      let renderedContent = tplRow?.body || `Plantilla automática (${templateSid})`;
      for (const [k, v] of Object.entries(variables)) {
        renderedContent = renderedContent.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), v);
      }

      await deps.saveMessage(
        chat.id,
        chat.user_id,
        'assistant',
        renderedContent,
        {
          is_automation: true,
          temporal_workflow: true,
          automation_name: automationName,
          template_sid: templateSid,
          template_name: tplRow?.friendly_name || null,
        },
        sendRes?.sid || null
      );

      await deps.updateAgentMemory(
        chat.id,
        { role: 'assistant', content: `[Automatización - ${automationName}]: ${renderedContent}` },
        { userPhone: chat.users.phone_number, userId: chat.user_id }
      );

      return { status: 'sent', messageSid: sendRes?.sid };
    },

    async notifyAdminActivity(input: {
      chatId: string;
      automationName: string;
      stepIndex: number;
      step: EventAutomationStep;
    }): Promise<{ status: string; notifiedCount: number }> {
      const deps = await resolveDeps();
      const { chatId, automationName, step } = input;
      const payload = step.action_payload || step;
      const targetPhones = Array.isArray(payload.target_phones) ? payload.target_phones : [];

      if (targetPhones.length === 0) {
        return { status: 'skipped_no_targets', notifiedCount: 0 };
      }

      const { data: chat } = await deps.supabaseAdmin
        .from('chats')
        .select('id, funnel_stage, users (phone_number, display_name)')
        .eq('id', chatId)
        .maybeSingle();

      const customerName = chat?.users?.display_name || 'Prospecto';
      const customerPhone = chat?.users?.phone_number || '';
      const funnelStage = chat?.funnel_stage || 'N/A';

      const alertText = String(payload.message || 'Alerta de seguimiento de cliente')
        .replace(/\{\{customer_name\}\}/g, customerName)
        .replace(/\{\{customer_phone\}\}/g, customerPhone)
        .replace(/\{\{funnel_stage\}\}/g, funnelStage)
        .replace(/\{\{flow_name\}\}/g, automationName);

      let notifiedCount = 0;
      for (const adminPhone of targetPhones) {
        const cleanAdminPhone = String(adminPhone).replace(/[^\d+]/g, '');
        if (cleanAdminPhone.length < 8) continue;

        if (payload.notify_mode !== 'custom_text' && payload.template_sid) {
          await deps.sendWhatsAppTemplate(cleanAdminPhone, payload.template_sid, {
            '1': customerName,
            '2': customerPhone,
            '3': funnelStage,
            '4': alertText,
            ...(payload.variables || {}),
          });
        } else {
          await deps.sendWhatsAppMessage(cleanAdminPhone, alertText);
        }
        notifiedCount += 1;
      }

      return { status: 'notified', notifiedCount };
    },

    async executeWebhookActivity(input: {
      chatId: string;
      step: EventAutomationStep;
      eventPayload?: Record<string, any>;
    }): Promise<{ status: string; httpStatus?: number }> {
      const deps = await resolveDeps();
      const payload = input.step.action_payload || input.step;
      const targetUrl = String(payload.url || '').trim();

      if (!/^https?:\/\//i.test(targetUrl)) {
        deps.logger.warn('Temporal Automation: Invalid webhook URL skipped', { chatId: input.chatId, targetUrl });
        return { status: 'skipped_invalid_url' };
      }

      const method = String(payload.method || 'POST').toUpperCase();
      const response = await deps.httpClient.request({
        url: targetUrl,
        method,
        headers: payload.headers || { 'Content-Type': 'application/json' },
        data: {
          chatId: input.chatId,
          eventPayload: input.eventPayload || {},
          ...(payload.body || {}),
        },
        timeout: 10000,
      });

      return { status: 'executed', httpStatus: response.status };
    },

    async updateChatStageActivity(input: {
      chatId: string;
      stage: string;
    }): Promise<{ status: string }> {
      const deps = await resolveDeps();
      const { chatId, stage } = input;
      if (!stage) return { status: 'skipped_empty_stage' };

      const nowIso = new Date().toISOString();
      await deps.supabaseAdmin
        .from('chats')
        .update({ funnel_stage: stage, updated_at: nowIso })
        .eq('id', chatId);

      await deps.supabaseAdmin
        .from('projects')
        .update({ estatus_embudo: stage, updated_at: nowIso })
        .eq('chat_id', chatId);

      return { status: 'updated' };
    },

    async logSkippedActionActivity(input: {
      chatId: string;
      actionType: string;
      reason: string;
    }): Promise<{ status: string }> {
      const deps = await resolveDeps();
      deps.logger.info('Temporal Automation: Action skipped', input);
      return { status: 'skipped' };
    },
  };
}

export type AutomationActivities = ReturnType<typeof createAutomationActivities>;
export const automationActivities: AutomationActivities = createAutomationActivities();
