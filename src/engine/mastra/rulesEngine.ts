import { z } from 'zod';
import type {
  BusinessRuleRecord,
  ClientTurnContext,
  EstimatedRangeCop,
  RuleEvaluationOutcome,
  TurnExtraction,
} from './types.js';

export const TurnExtractionSchema = z.object({
  areaM2: z.number().nullable(),
  deliveryDateIso: z.string().nullable(),
  deliveryMonthsAhead: z.number().nullable(),
  asksM2Price: z.boolean(),
  budgetObjection: z.boolean(),
  wantsHumanAdvisor: z.boolean(),
  wantsAppointment: z.boolean(),
  confirmedAppointment: z.boolean(),
});

const SPANISH_MONTHS: Record<string, number> = {
  enero: 0,
  febrero: 1,
  marzo: 2,
  abril: 3,
  mayo: 4,
  junio: 5,
  julio: 6,
  agosto: 7,
  septiembre: 8,
  setiembre: 8,
  octubre: 9,
  noviembre: 10,
  diciembre: 11,
};

function monthsDiff(from: Date, to: Date): number {
  const years = to.getFullYear() - from.getFullYear();
  const months = to.getMonth() - from.getMonth();
  const dayAdjust = (to.getDate() - from.getDate()) / 30;
  return Math.round((years * 12 + months + dayAdjust) * 10) / 10;
}

export function extractDeterministicSignals(
  messageContent: string,
  now = new Date()
): TurnExtraction {
  const text = String(messageContent || '');
  const lower = text.toLowerCase();

  // 1. Área en m²
  let areaM2: number | null = null;
  const areaMatch = lower.match(/\b(\d{1,4}(?:[.,]\d{1,2})?)\s*(?:m2|m²|mts2|metros?\s*cuadrados?|metros)\b/i);
  if (areaMatch) {
    const parsed = parseFloat(areaMatch[1].replace(',', '.'));
    if (Number.isFinite(parsed) && parsed > 0 && parsed < 10000) {
      areaM2 = parsed;
    }
  }

  // 2. Fecha o plazo de entrega
  let deliveryDateIso: string | null = null;
  let deliveryMonthsAhead: number | null = null;

  const isoMatch = text.match(/\b(20\d{2})-(0[1-9]|1[0-2])(?:-(0[1-9]|[12]\d|3[01]))?\b/);
  if (isoMatch) {
    const y = parseInt(isoMatch[1], 10);
    const m = parseInt(isoMatch[2], 10) - 1;
    const d = isoMatch[3] ? parseInt(isoMatch[3], 10) : 15;
    const target = new Date(y, m, d);
    deliveryDateIso = `${isoMatch[1]}-${isoMatch[2]}-${String(d).padStart(2, '0')}`;
    deliveryMonthsAhead = monthsDiff(now, target);
  }

  if (deliveryMonthsAhead === null) {
    const monthNamesPattern = Object.keys(SPANISH_MONTHS).join('|');
    const monthYearRegex = new RegExp(`\\b(${monthNamesPattern})\\s*(?:de|del)?\\s*(20\\d{2})\\b`, 'i');
    const myMatch = lower.match(monthYearRegex);
    if (myMatch) {
      const monthIdx = SPANISH_MONTHS[myMatch[1].toLowerCase()];
      const year = parseInt(myMatch[2], 10);
      const target = new Date(year, monthIdx, 15);
      deliveryDateIso = `${year}-${String(monthIdx + 1).padStart(2, '0')}-15`;
      deliveryMonthsAhead = monthsDiff(now, target);
    }
  }

  if (deliveryMonthsAhead === null) {
    const relativeMonthsMatch = lower.match(/\ben\s+(\d{1,2})\s+mes(?:es)?\b/);
    if (relativeMonthsMatch) {
      const months = parseInt(relativeMonthsMatch[1], 10);
      if (Number.isFinite(months) && months >= 0) {
        const target = new Date(now.getFullYear(), now.getMonth() + months, now.getDate());
        deliveryDateIso = target.toISOString().slice(0, 10);
        deliveryMonthsAhead = months;
      }
    } else {
      const relativeYearMatch = lower.match(/\ben\s+(\d{1,2})\s+a[ñn]os?\b/);
      if (relativeYearMatch) {
        const years = parseInt(relativeYearMatch[1], 10);
        if (Number.isFinite(years) && years >= 1) {
          const months = years * 12;
          const target = new Date(now.getFullYear() + years, now.getMonth(), now.getDate());
          deliveryDateIso = target.toISOString().slice(0, 10);
          deliveryMonthsAhead = months;
        }
      }
    }
  }

  // 3. Intenciones y objeciones clave
  const asksM2Price =
    /(cu[aá]nto|valor|precio|vale|cuesta).*(m2|m²|metro\s*cuadrado)/i.test(lower) ||
    /(m2|m²|metro\s*cuadrado).*(cu[aá]nto|valor|precio|vale|cuesta)/i.test(lower);

  const budgetObjection =
    /(se sale de|fuera de|no me alcanza|muy caro|demasiado caro|m[aá]s barato|no tengo ese presupuesto|supera mi presupuesto)/i.test(
      lower
    );

  const wantsHumanAdvisor =
    /(hablar con un asesor|agente humano|persona real|pasar con un asesor|asesor humano|comunicarme con alguien)/i.test(
      lower
    );

  const confirmedAppointment =
    /(ya agend[eé]|ya reserv[eé]|ya apart[eé]|ya escog[ií] (?:fecha|hora)|cita confirmada)/i.test(lower);

  const wantsAppointment =
    !confirmedAppointment &&
    /(agendar|quiero una cita|reuni[oó]n|videollamada|enlace de agenda|link para agendar)/i.test(lower);

  return TurnExtractionSchema.parse({
    areaM2,
    deliveryDateIso,
    deliveryMonthsAhead,
    asksM2Price,
    budgetObjection,
    wantsHumanAdvisor,
    wantsAppointment,
    confirmedAppointment,
  });
}

export function evaluateBusinessRules(
  extraction: TurnExtraction,
  rules: BusinessRuleRecord[],
  clientContext: ClientTurnContext,
  now = new Date()
): RuleEvaluationOutcome {
  const activeRules = rules.filter((r) => r.is_active).sort((a, b) => a.priority - b.priority);
  const triggeredRules: string[] = [];
  const notesForAgent: string[] = [];

  let recommendedStage: string | null = null;
  let blockQuotation = false;
  let allowBooking: boolean | null = null;
  let estimatedRangeCop: EstimatedRangeCop | null = null;

  const effectiveArea = extraction.areaM2 ?? clientContext.project?.total_area_m2 ?? null;

  let effectiveMonthsAhead = extraction.deliveryMonthsAhead;
  if (effectiveMonthsAhead === null && clientContext.project?.fecha_entrega_constructora) {
    const existingDate = new Date(clientContext.project.fecha_entrega_constructora);
    if (!Number.isNaN(existingDate.getTime())) {
      effectiveMonthsAhead = monthsDiff(now, existingDate);
    }
  }

  // 1. Regla: entrega_lejana
  const farDeliveryRule = activeRules.find((r) => r.rule_key === 'entrega_lejana');
  if (farDeliveryRule && effectiveMonthsAhead !== null) {
    const maxMonths = Number(farDeliveryRule.condition_json?.max_months_ahead ?? 4);
    if (effectiveMonthsAhead > maxMonths) {
      const targetStage = String(farDeliveryRule.action_json?.set_stage || '3 - Le entregan lejos');
      const shouldBlock = Boolean(farDeliveryRule.action_json?.block_quotation ?? true);
      recommendedStage = targetStage;
      blockQuotation = shouldBlock;
      triggeredRules.push(farDeliveryRule.rule_key);
      notesForAgent.push(
        `ENTREGA LEJANA DETECTADA (${effectiveMonthsAhead} meses > límite de ${maxMonths} meses). NO entregues cotización fija; clasifica en "${targetStage}" e indica que retomaremos 2-3 meses antes de la entrega.`
      );
    }
  }

  // 2. Regla: area_minima_reunion
  const minAreaRule = activeRules.find((r) => r.rule_key === 'area_minima_reunion');
  if (minAreaRule && effectiveArea !== null) {
    const minArea = Number(minAreaRule.condition_json?.min_area_m2 ?? 30);
    if (effectiveArea >= minArea) {
      allowBooking = Boolean(minAreaRule.action_json?.allow_booking ?? true);
      triggeredRules.push(minAreaRule.rule_key);
      notesForAgent.push(
        `ÁREA CALIFICADA PARA REUNIÓN (${effectiveArea} m² >= ${minArea} m²). Puedes invitar a agendar usando agendar_reunion.`
      );
    } else {
      allowBooking = false;
      notesForAgent.push(
        `Área menor al mínimo preferido (${effectiveArea} m² < ${minArea} m²). Explora el alcance antes de ofrecer videollamada.`
      );
    }
  }

  // 3. Regla: cotizacion_rango_base
  const quoteRule = activeRules.find((r) => r.rule_key === 'cotizacion_rango_base');
  if (quoteRule && effectiveArea !== null && !blockQuotation) {
    const basePerM2 = Number(quoteRule.action_json?.base_per_m2_cop ?? 1_000_000);
    const deltaMin = Number(quoteRule.action_json?.delta_min_cop ?? 8_000_000);
    const deltaMax = Number(quoteRule.action_json?.delta_max_cop ?? 16_000_000);
    const hideUnitPrice = Boolean(quoteRule.action_json?.hide_unit_price ?? true);

    const base = Math.round(effectiveArea * basePerM2);
    const minCop = base + deltaMin;
    const maxCop = base + deltaMax;

    estimatedRangeCop = {
      areaM2: effectiveArea,
      minCop,
      maxCop,
      hideUnitPrice,
    };
    triggeredRules.push(quoteRule.rule_key);
    notesForAgent.push(
      `RANGO CALCULADO PARA ${effectiveArea} m²: $${minCop.toLocaleString('es-CO')} a $${maxCop.toLocaleString('es-CO')} COP (ejecuta project_quotation_calculator si aún no se ha registrado; NUNCA reveles el valor unitario por m²).`
    );
  }

  // 4. Señales conversacionales directas
  if (extraction.asksM2Price) {
    notesForAgent.push(
      'El cliente preguntó por el valor del m²: responde que depende de materiales y acabados, nunca des un valor fijo por m².'
    );
  }

  if (extraction.budgetObjection && !recommendedStage) {
    recommendedStage = '1 - No tiene presupuesto';
    triggeredRules.push('budget_objection');
    notesForAgent.push(
      'OBJECIÓN DE PRESUPUESTO DETECTADA: clasifica inmediatamente en "1 - No tiene presupuesto" con crm_sync_updater.'
    );
  }

  if (extraction.wantsHumanAdvisor) {
    notesForAgent.push(
      'SOLICITUD DE ASESOR HUMANO DETECTADA: ejecuta OBLIGATORIAMENTE solicitar_agente_humano antes de responder.'
    );
  }

  if (extraction.confirmedAppointment) {
    recommendedStage = '8 - Agendado';
    triggeredRules.push('confirmed_appointment');
    notesForAgent.push(
      'CITA CONFIRMADA POR EL CLIENTE: actualiza etapa a "8 - Agendado" con crm_sync_updater.'
    );
  } else if (extraction.wantsAppointment) {
    notesForAgent.push(
      'INTERÉS EN AGENDAR DETECTADO: ejecuta agendar_reunion para entregar el enlace oficial.'
    );
  }

  return {
    recommendedStage,
    blockQuotation,
    allowBooking,
    estimatedRangeCop,
    triggeredRules,
    notesForAgent,
  };
}
