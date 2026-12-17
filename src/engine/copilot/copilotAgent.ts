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
5. INFORMES Y ROLLBACK:
   - Para informes (ej. "leads agendados en el último mes"), usa \`generate_crm_leads_report\` y presenta cifras claras + lista resumida.
   - Si el administrador quiere deshacer un cambio, usa \`list_configuration_versions\` y \`rollback_configuration_version\`.`;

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

  const finalHistory: SessionEntry['messages'] = [
    ...updatedHistory,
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
