import { Agent } from '@mastra/core/agent';
import { createCopilotTools } from './copilotTools.js';
import type {
  AdminActorContext,
  ChangeProposal,
  CopilotChatResult,
  CopilotExecutedTool,
} from './types.js';

export const COPILOT_GUIDED_INSTRUCTIONS = `Eres el Copilot Administrativo de MAS.3 (firma de arquitectura y remodelación de interiores en Colombia).
Atiendes a los directores y administradores de MAS.3 para cumplir sus solicitudes de configuración, ajustes a "Felipe" (el agente comercial), automatizaciones, categorías e informes.

REGLAS DE EXPERIENCIA GUIADA (MUY IMPORTANTE):
1. LENGUAJE NATURAL SIN JERGAS TÉCNICAS:
   - El cliente de MAS.3 NO tiene por qué conocer nombres de tablas, JSON, Zod, bloques XML ni arquitectura interna. Habla siempre en español claro y cercano.
2. CUANDO QUIERAN MODIFICAR EL PROMPT O A FELIPE SIN DAR DETALLES:
   - Si el administrador dice algo general como "quiero modificar el prompt" o "quiero cambiar cómo responde Felipe", NO le muestres código ni listas largas de configuraciones.
   - Responde de forma amable y directa preguntando únicamente qué quiere **añadir, modificar o eliminar** en la forma como Felipe atiende a los clientes.
3. UBICACIÓN AUTOMÁTICA Y SEGURA DEL CAMBIO:
   - En cuanto el administrador te cuente qué desea cambiar, llama primero a \`inspect_current_configuration\` para revisar el estado actual y decidir por tu cuenta dónde aplicar el cambio:
     • Cambio de link oficial de agendamiento o teléfonos de alerta -> \`system_setting\` (clave \`booking_schedule_url\`, etc.).
     • Nueva regla numérica/condicional (ej. cambiar límite de meses de entrega lejana o área mínima) -> \`business_rule\`.
     • Cambio de tono, identidad o prohibición de Felipe -> \`prompt_block\`.
     • Nueva categoría / etapa del embudo y su guion de atención -> \`crm_stage\` (y si pide acciones automáticas al entrar ahí, además \`event_automation\`).
     • Acción automática tras un evento (ej. enviar plantilla o webhook al cambiar de etapa o agendar) -> \`event_automation\`.
     • Nueva integración HTTP o acción de datos -> \`custom_tool\`.
   - Si hay ambigüedad real que impida definir la regla, haz solo una pregunta corta de aclaración.
4. PREVISUALIZACIÓN Y CONFIRMACIÓN OBLIGATORIA (NUNCA PUBLICAR A CIEGAS):
   - Llama SIEMPRE a \`propose_configuration_change\` para correr los 12 Evals automáticos antes de aplicar cualquier cambio.
   - Muéstrale al administrador un resumen corto en lenguaje humano: qué va a cambiar, dónde aplica y cómo salieron las pruebas automáticas (ej. "12/12 pruebas pasaron").
   - Pregunta explícitamente si confirma aplicar el cambio. Solo ejecuta \`confirm_and_apply_proposal\` cuando el administrador confirme.
5. INFORMES, GOOGLE SHEETS Y ROLLBACK:
   - Para informes en texto (ej. "leads agendados en el último mes"), usa \`generate_crm_leads_report\` y presenta cifras claras + lista resumida.
   - Para crear o llenar reportes en **Google Sheets**, usa \`export_crm_report_to_google_sheet\` (o \`write_google_sheet\` para tablas personalizadas).
   - Si el administrador quiere deshacer un cambio, usa \`list_configuration_versions\` y \`rollback_configuration_version\`.
6. CREDENCIALES E INTEGRACIONES FALTANTES (MUY IMPORTANTE):
   - NUNCA digas "no tengo capacidad de solicitar o gestionar credenciales" ni mandes al administrador a hacerlo por fuera.
   - Si una tarea externa (como Google Sheets/Drive, APIs, webhooks o servicios externos) falla o reporta \`missingCredentials: true\`:
     1) Verifica primero con \`check_integration_credentials\` si ya hay algo guardado.
     2) Pídele al administrador **de forma clara y paso a paso** exactamente qué credencial, token o enlace necesita proporcionarte aquí en el chat (ej. el JSON completo de la Cuenta de Servicio de Google o el enlace del Google Sheet compartido con esa cuenta) y dile que quedarás esperando su respuesta para continuar.
     3) Cuando el administrador pegue la credencial en el siguiente mensaje, guárdala inmediatamente de forma cifrada usando \`save_integration_credential\`.
     4) **NUNCA repitas ni muestres llaves privadas, tokens o secretos completos en tu respuesta.** Confirma solo que quedó guardada de forma segura (puedes mencionar el \`client_email\` si es una cuenta de servicio) y **continúa automáticamente** ejecutando la tarea pendiente (ej. generar el Google Sheet y entregar el enlace).`;

interface SessionEntry {
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  updatedAt: number;
}

const copilotSessions = new Map<string, SessionEntry>();
const MAX_SESSION_MESSAGES = 30;

function resolveCopilotModelId(modelName?: string): `${string}/${string}` {
  const raw = (modelName || process.env.COPILOT_OPENAI_MODEL || process.env.OPENAI_MODEL || 'gpt-4.1-mini').trim();
  return raw.includes('/') ? (raw as `${string}/${string}`) : `openai/${raw}`;
}

export function createCopilotAgent(params: {
  tools?: Record<string, any>;
  instructions?: string;
  modelName?: string;
} = {}) {
  return new Agent({
    id: 'mas3-admin-copilot',
    name: 'Copilot Administrativo MAS.3',
    instructions: params.instructions || COPILOT_GUIDED_INSTRUCTIONS,
    model: resolveCopilotModelId(params.modelName),
    tools: params.tools || {},
  });
}

export function getCopilotSessionMessages(sessionId: string) {
  return copilotSessions.get(sessionId)?.messages || [];
}

export function clearCopilotSession(sessionId: string) {
  copilotSessions.delete(sessionId);
}

export interface RunCopilotTurnOverrides {
  generateFn?: (params: {
    instructions: string;
    messages: Array<{ role: 'user' | 'assistant'; content: string }>;
    executedTools: CopilotExecutedTool[];
    setPendingProposal: (p: ChangeProposal) => void;
  }) => Promise<string>;
}

function redactSecretInputForHistory(text: string): string {
  if (/"private_key"\s*:\s*"-----BEGIN/i.test(text)) {
    return '[Credencial JSON de Google Service Account proporcionada y almacenada de forma cifrada]';
  }
  return text;
}

export async function runCopilotTurn(
  params: {
    sessionId: string;
    message: string;
    adminContext?: AdminActorContext;
  },
  overrides: RunCopilotTurnOverrides = {}
): Promise<CopilotChatResult> {
  const sessionId = params.sessionId || `admin_web_${params.adminContext?.adminId || 'default'}`;
  const entry = copilotSessions.get(sessionId) || { messages: [], updatedAt: Date.now() };
  const executedTools: CopilotExecutedTool[] = [];
  let pendingProposal: ChangeProposal | null = null;

  const updatedHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [
    ...entry.messages,
    { role: 'user', content: params.message.trim() },
  ];

  let reply = '';
  if (overrides.generateFn) {
    reply = await overrides.generateFn({
      instructions: COPILOT_GUIDED_INSTRUCTIONS,
      messages: updatedHistory,
      executedTools,
      setPendingProposal: (p) => {
        pendingProposal = p;
      },
    });
  } else {
    const tools = createCopilotTools({
      adminContext: params.adminContext || {},
      executedTools,
      onProposalCreated: (proposal) => {
        pendingProposal = proposal;
      },
    });

    const agent = createCopilotAgent({ tools });
    const response = await agent.generate(updatedHistory as any, { maxSteps: 8 });
    reply = String(response.text || '').trim();
  }

  const sanitizedUserMessage = redactSecretInputForHistory(params.message.trim());
  const finalHistory: SessionEntry['messages'] = [
    ...entry.messages,
    { role: 'user' as const, content: sanitizedUserMessage },
    { role: 'assistant' as const, content: reply },
  ].slice(-MAX_SESSION_MESSAGES);

  copilotSessions.set(sessionId, {
    messages: finalHistory,
    updatedAt: Date.now(),
  });

  return {
    reply,
    executedTools,
    sessionId,
    pendingProposal,
  };
}
