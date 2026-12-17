import type {
  ClientTurnContext,
  CrmStageRecord,
  PromptBlockRecord,
  RuleEvaluationOutcome,
} from './types.js';

const DAYS_ES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MONTHS_ES = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

export function buildColombiaCalendarTable(now = new Date()): {
  fechaActualFormatted: string;
  isoActual: string;
  calendarTable: string;
} {
  const bogotaDateStr = now.toLocaleDateString('en-US', { timeZone: 'America/Bogota' });
  const baseDate = new Date(bogotaDateStr);

  const fechaActualFormatted = now.toLocaleString('es-CO', {
    timeZone: 'America/Bogota',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });

  let calendarTable = 'CALENDARIO DETERMINISTA DE REFERENCIA (COLOMBIA GMT-5):\n';
  for (let i = 0; i < 14; i++) {
    const d = new Date(baseDate.getTime() + i * 24 * 3600 * 1000);
    const year = d.getFullYear();
    const monthName = MONTHS_ES[d.getMonth()];
    const monthNum = String(d.getMonth() + 1).padStart(2, '0');
    const dayNum = String(d.getDate()).padStart(2, '0');
    const dayName = DAYS_ES[d.getDay()];

    let label = '';
    if (i === 0) label = ' (HOY)';
    else if (i === 1) label = ' (MAÑANA)';
    else if (i <= 7) label = ' (ESTA SEMANA)';
    else label = ' (PRÓXIMA SEMANA)';

    calendarTable += `- ${dayName.toUpperCase()} ${dayNum} de ${monthName} de ${year}${label} -> ${year}-${monthNum}-${dayNum}\n`;
  }

  return {
    fechaActualFormatted,
    isoActual: now.toISOString(),
    calendarTable: calendarTable.trimEnd(),
  };
}

export function resolveStageForContext(
  stages: CrmStageRecord[],
  targetStageLabel: string
): CrmStageRecord | null {
  if (!stages.length) return null;
  const normalizedTarget = targetStageLabel.trim().toLowerCase();

  const exact = stages.find(
    (s) =>
      s.label.trim().toLowerCase() === normalizedTarget ||
      s.slug.trim().toLowerCase() === normalizedTarget
  );
  if (exact) return exact;

  // Fallback a etapa inicial "4 - Escribió" o la primera activa
  return (
    stages.find((s) => s.slug === 'escribio') ||
    stages.find((s) => s.label.toLowerCase().includes('escribió')) ||
    stages[0]
  );
}

export function compileLayeredSystemPrompt(params: {
  blocks: PromptBlockRecord[];
  stage: CrmStageRecord | null;
  clientContext: ClientTurnContext;
  bookingUrl: string;
  ruleOutcome: RuleEvaluationOutcome;
  now?: Date;
}): string {
  const { blocks, stage, clientContext, bookingUrl, ruleOutcome, now = new Date() } = params;
  const activeBlocks = blocks
    .filter((b) => b.is_active)
    .slice()
    .sort((a, b) => a.priority - b.priority);

  const identityAndTone = activeBlocks.filter(
    (b) => b.block_type === 'identity' || b.block_type === 'tone'
  );
  const guardrails = activeBlocks.filter((b) => b.block_type === 'guardrail');
  const additional = activeBlocks.filter(
    (b) => b.block_type === 'instruction' || b.block_type === 'few_shot'
  );

  const { fechaActualFormatted, isoActual, calendarTable } = buildColombiaCalendarTable(now);

  const identidadBlock = identityAndTone
    .map((b) => `- ${b.title}: ${b.content}`)
    .join('\n');

  const guardrailsBlock = guardrails
    .map((b, idx) => `R${idx + 1} [${b.block_key}]: ${b.content}`)
    .join('\n');

  const missingData: string[] = [];
  if (!clientContext.registeredName) missingData.push('nombre_cliente');
  if (!clientContext.project?.total_area_m2) missingData.push('area_m2');
  if (!clientContext.project?.fecha_entrega_constructora) missingData.push('fecha_entrega_constructora');

  const projectSummaryLines: string[] = [];
  if (clientContext.project?.total_area_m2) {
    projectSummaryLines.push(`area_m2=${clientContext.project.total_area_m2}`);
  }
  if (clientContext.project?.budget_total) {
    projectSummaryLines.push(`presupuesto_cop=${clientContext.project.budget_total}`);
  }
  if (clientContext.project?.fecha_entrega_constructora) {
    projectSummaryLines.push(`fecha_entrega=${clientContext.project.fecha_entrega_constructora}`);
  }
  if (clientContext.project?.valor_cotizado_min && clientContext.project?.valor_cotizado_max) {
    projectSummaryLines.push(
      `cotizacion_registrada=$${Number(clientContext.project.valor_cotizado_min).toLocaleString('es-CO')} - $${Number(clientContext.project.valor_cotizado_max).toLocaleString('es-CO')} COP`
    );
  }

  const ruleNotes =
    ruleOutcome.notesForAgent.length > 0
      ? ruleOutcome.notesForAgent.map((n) => `  - ${n}`).join('\n')
      : '  - Ninguna transición automática forzada en este turno.';

  const estadoClienteBlock = [
    `fecha_colombia: ${fechaActualFormatted} (${isoActual})`,
    `canal: ${clientContext.channel}`,
    `nombre_cliente: ${
      clientContext.registeredName
        ? `${clientContext.registeredName} (YA REGISTRADO)`
        : 'NO REGISTRADO AÚN (si lo menciona, ejecuta update_user_display_name)'
    }`,
    `etapa_crm_actual: ${stage?.label || clientContext.funnelStage}`,
    `datos_proyecto: ${projectSummaryLines.length > 0 ? projectSummaryLines.join(' | ') : 'sin datos aún'}`,
    `datos_faltantes: ${missingData.length > 0 ? missingData.join(', ') : 'ninguno'}`,
    `link_agendamiento_activo: ${bookingUrl}`,
    `decisiones_deterministas_calculadas:\n${ruleNotes}`,
    calendarTable,
  ].join('\n');

  const playbookBlock = stage
    ? `Etapa activa: ${stage.label}\nObjetivo y guía de conversación:\n${stage.playbook_prompt}`
    : 'Etapa activa: General\nOrienta al cliente con el proceso de remodelación integral de Mas3.';

  const sections = [
    `<identidad_y_voz>\n${identidadBlock || 'Eres Felipe, arquitecto asesor de Mas3.'}\n</identidad_y_voz>`,
    `<reglas_inviolables>\n${guardrailsBlock || 'Respeta las políticas comerciales de Mas3.'}\n</reglas_inviolables>`,
    `<estado_verificado_del_cliente>\n${estadoClienteBlock}\n</estado_verificado_del_cliente>`,
    `<playbook_etapa_actual>\n${playbookBlock}\n</playbook_etapa_actual>`,
  ];

  if (additional.length > 0) {
    const extraText = additional.map((b) => `- ${b.title}: ${b.content}`).join('\n');
    sections.push(`<instrucciones_adicionales>\n${extraText}\n</instrucciones_adicionales>`);
  }

  return sections.join('\n\n');
}
