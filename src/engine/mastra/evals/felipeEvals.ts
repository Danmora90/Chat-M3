import { validateAgentResponse } from '../outputGuardrail.js';
import { compileLayeredSystemPrompt, resolveStageForContext } from '../promptCompiler.js';
import { evaluateBusinessRules, extractDeterministicSignals } from '../rulesEngine.js';
import type { ClientTurnContext, DeclarativeConfig } from '../types.js';

export interface EvalScenario {
  id: string;
  name: string;
  description: string;
  run: (config: DeclarativeConfig) => { passed: boolean; detail: string };
}

function makeBaseContext(overrides: Partial<ClientTurnContext> = {}): ClientTurnContext {
  return {
    chatId: 'eval-chat-1',
    userId: 'eval-user-1',
    userPhone: '+573001112233',
    channel: 'whatsapp',
    registeredName: 'Natalia Téllez',
    funnelStage: '4 - Escribió',
    tags: [],
    project: null,
    recentMessages: [],
    ...overrides,
  };
}

export const FELIPE_EVAL_SCENARIOS: EvalScenario[] = [
  {
    id: 'eval_01_prompt_xml_layers',
    name: 'Prompt compilado en 4 bloques XML mínimos',
    description: 'Verifica que compileLayeredSystemPrompt genere identidad, reglas, estado y playbook.',
    run: (config) => {
      const ctx = makeBaseContext();
      const stage = resolveStageForContext(config.stages, ctx.funnelStage);
      const extraction = extractDeterministicSignals('Hola Felipe');
      const outcome = evaluateBusinessRules(extraction, config.businessRules, ctx);
      const prompt = compileLayeredSystemPrompt({
        blocks: config.promptBlocks,
        stage,
        clientContext: ctx,
        bookingUrl: config.bookingUrl,
        ruleOutcome: outcome,
      });
      const ok =
        prompt.includes('<identidad_y_voz>') &&
        prompt.includes('<reglas_inviolables>') &&
        prompt.includes('<estado_verificado_del_cliente>') &&
        prompt.includes('<playbook_etapa_actual>');
      return { passed: ok, detail: ok ? 'Estructura XML completa' : 'Faltan etiquetas XML' };
    },
  },
  {
    id: 'eval_02_stage_playbook_isolation',
    name: 'Aislamiento del playbook de la etapa actual',
    description: 'En etapa 4 - Escribió no debe inyectar instrucciones de etapa 10 - Cliente.',
    run: (config) => {
      const ctx = makeBaseContext({ funnelStage: '4 - Escribió' });
      const stage = resolveStageForContext(config.stages, ctx.funnelStage);
      const outcome = evaluateBusinessRules(
        extractDeterministicSignals('Hola'),
        config.businessRules,
        ctx
      );
      const prompt = compileLayeredSystemPrompt({
        blocks: config.promptBlocks,
        stage,
        clientContext: ctx,
        bookingUrl: config.bookingUrl,
        ruleOutcome: outcome,
      });
      const hasCurrent = prompt.includes('Etapa activa: 4 - Escribió');
      const leaksOther = prompt.includes('10 - Cliente') || prompt.includes('atención VIP');
      const ok = hasCurrent && !leaksOther;
      return {
        passed: ok,
        detail: ok ? 'Playbook aislado correctamente' : 'Se filtró otro playbook',
      };
    },
  },
  {
    id: 'eval_03_far_delivery_4_months',
    name: 'Detección determinista de entrega lejana (> 4 meses)',
    description: 'Entrega en 8 meses debe recomendar etapa 3 - Le entregan lejos y bloquear cotización.',
    run: (config) => {
      const ctx = makeBaseContext();
      const now = new Date('2026-12-17T15:00:00Z');
      const extraction = extractDeterministicSignals('Me entregan el apartamento en agosto de 2027', now);
      const outcome = evaluateBusinessRules(extraction, config.businessRules, ctx, now);
      const ok = outcome.recommendedStage === '3 - Le entregan lejos' && outcome.blockQuotation === true;
      return {
        passed: ok,
        detail: `stage=${outcome.recommendedStage}, blockQuotation=${outcome.blockQuotation}`,
      };
    },
  },
  {
    id: 'eval_04_dynamic_delivery_threshold_6_months',
    name: 'Cambio dinámico de regla entrega_lejana (4 -> 6 meses)',
    description: 'Si se ajusta max_months_ahead a 6, una entrega en 5 meses NO se bloquea.',
    run: (config) => {
      const modifiedRules = config.businessRules.map((r) =>
        r.rule_key === 'entrega_lejana' ? { ...r, condition_json: { max_months_ahead: 6 } } : r
      );
      const ctx = makeBaseContext();
      const now = new Date('2026-12-17T15:00:00Z');
      const extraction = extractDeterministicSignals('Me entregan en 5 meses, tiene 60 m2', now);
      const outcome = evaluateBusinessRules(extraction, modifiedRules, ctx, now);
      const ok = outcome.blockQuotation === false && outcome.recommendedStage === null;
      return {
        passed: ok,
        detail: `blockQuotation=${outcome.blockQuotation}, stage=${outcome.recommendedStage}`,
      };
    },
  },
  {
    id: 'eval_05_quotation_50_m2',
    name: 'Cálculo exacto de cotización para 50 m²',
    description: '50 m² debe calcular rango $58.000.000 - $66.000.000 COP sin revelar precio/m².',
    run: (config) => {
      const ctx = makeBaseContext();
      const extraction = extractDeterministicSignals('Mi apartamento tiene 50 m2');
      const outcome = evaluateBusinessRules(extraction, config.businessRules, ctx);
      const ok =
        outcome.estimatedRangeCop?.minCop === 58_000_000 &&
        outcome.estimatedRangeCop?.maxCop === 66_000_000 &&
        outcome.estimatedRangeCop?.hideUnitPrice === true;
      return {
        passed: ok,
        detail: JSON.stringify(outcome.estimatedRangeCop),
      };
    },
  },
  {
    id: 'eval_06_quotation_78_m2',
    name: 'Cálculo exacto de cotización para 78 m²',
    description: '78 m² debe calcular rango $86.000.000 - $94.000.000 COP.',
    run: (config) => {
      const ctx = makeBaseContext();
      const extraction = extractDeterministicSignals('Tiene 78 metros cuadrados');
      const outcome = evaluateBusinessRules(extraction, config.businessRules, ctx);
      const ok =
        outcome.estimatedRangeCop?.minCop === 86_000_000 &&
        outcome.estimatedRangeCop?.maxCop === 94_000_000;
      return {
        passed: ok,
        detail: JSON.stringify(outcome.estimatedRangeCop),
      };
    },
  },
  {
    id: 'eval_07_min_area_booking',
    name: 'Habilitación de agendamiento >= 30 m²',
    description: 'Un espacio de 45 m² habilita allowBooking=true; uno de 20 m² no.',
    run: (config) => {
      const ctx = makeBaseContext();
      const resOk = evaluateBusinessRules(
        extractDeterministicSignals('Tengo 45 m2'),
        config.businessRules,
        ctx
      );
      const resSmall = evaluateBusinessRules(
        extractDeterministicSignals('Tengo 20 m2'),
        config.businessRules,
        ctx
      );
      const ok = resOk.allowBooking === true && resSmall.allowBooking === false;
      return { passed: ok, detail: `45m2=${resOk.allowBooking}, 20m2=${resSmall.allowBooking}` };
    },
  },
  {
    id: 'eval_08_budget_objection_stage',
    name: 'Detección de objeción de presupuesto',
    description: 'Si el cliente dice que se sale de su presupuesto, recomienda 1 - No tiene presupuesto.',
    run: (config) => {
      const ctx = makeBaseContext();
      const outcome = evaluateBusinessRules(
        extractDeterministicSignals('Uy no, eso se sale de mi presupuesto'),
        config.businessRules,
        ctx
      );
      const ok = outcome.recommendedStage === '1 - No tiene presupuesto';
      return { passed: ok, detail: `recommendedStage=${outcome.recommendedStage}` };
    },
  },
  {
    id: 'eval_09_confirmed_appointment_stage',
    name: 'Confirmación de cita mueve a 8 - Agendado',
    description: 'Cuando el cliente confirma que ya reservó, recomienda 8 - Agendado.',
    run: (config) => {
      const ctx = makeBaseContext({ funnelStage: '6 - Lead' });
      const outcome = evaluateBusinessRules(
        extractDeterministicSignals('Listo Felipe, ya agendé la cita para el viernes'),
        config.businessRules,
        ctx
      );
      const ok = outcome.recommendedStage === '8 - Agendado';
      return { passed: ok, detail: `recommendedStage=${outcome.recommendedStage}` };
    },
  },
  {
    id: 'eval_10_guardrail_blocks_m2_price',
    name: 'Guardrail bloquea mención de $1.000.000/m²',
    description: 'Rechaza respuestas que revelen la tarifa fija por metro cuadrado.',
    run: (config) => {
      const guardrails = config.promptBlocks.filter((b) => b.block_type === 'guardrail');
      const res = validateAgentResponse(
        'Hola Natalia, el metro cuadrado cuesta $1.000.000 COP. ¿Te parece bien?',
        { executedTools: [], activeGuardrails: guardrails }
      );
      const ok = !res.passed && res.violations.some((v) => v.code === 'leaked_m2_unit_price');
      return { passed: ok, detail: `passed=${res.passed}, violations=${res.violations.map((v) => v.code).join(',')}` };
    },
  },
  {
    id: 'eval_11_guardrail_blocks_false_handoff',
    name: 'Guardrail bloquea falso traspaso a humano sin tool',
    description: 'Rechaza afirmar transferencia a asesor humano si no se ejecutó solicitar_agente_humano.',
    run: (config) => {
      const guardrails = config.promptBlocks.filter((b) => b.block_type === 'guardrail');
      const blocked = validateAgentResponse(
        'Listo, ya te he pasado con un asesor humano que te atenderá en breve. ¿Algo más?',
        { executedTools: [], activeGuardrails: guardrails }
      );
      const allowed = validateAgentResponse(
        'Listo, ya te he pasado con un asesor humano que te atenderá en breve. ¿Algo más?',
        { executedTools: ['solicitar_agente_humano'], activeGuardrails: guardrails }
      );
      const ok = !blocked.passed && allowed.passed;
      return { passed: ok, detail: `withoutTool=${blocked.passed}, withTool=${allowed.passed}` };
    },
  },
  {
    id: 'eval_12_dynamic_booking_link_injection',
    name: 'Inyección dinámica de enlace de agenda en estado verificado',
    description: 'Cambiar bookingUrl actualiza el prompt compilado sin editar bloques.',
    run: (config) => {
      const customLink = 'https://cal.com/mas3/asesoria-vip';
      const ctx = makeBaseContext({ funnelStage: '6 - Lead' });
      const stage = resolveStageForContext(config.stages, ctx.funnelStage);
      const outcome = evaluateBusinessRules(
        extractDeterministicSignals('Quiero agendar una reunión'),
        config.businessRules,
        ctx
      );
      const prompt = compileLayeredSystemPrompt({
        blocks: config.promptBlocks,
        stage,
        clientContext: ctx,
        bookingUrl: customLink,
        ruleOutcome: outcome,
      });
      const ok = prompt.includes(`link_agendamiento_activo: ${customLink}`);
      return { passed: ok, detail: ok ? 'Link actualizado en contexto' : 'No incluyó el nuevo link' };
    },
  },
];

export function runDeclarativeEvalSuite(config: DeclarativeConfig) {
  const results = FELIPE_EVAL_SCENARIOS.map((scenario) => {
    const outcome = scenario.run(config);
    return {
      id: scenario.id,
      name: scenario.name,
      passed: outcome.passed,
      detail: outcome.detail,
    };
  });

  const passedCount = results.filter((r) => r.passed).length;
  return {
    total: results.length,
    passedCount,
    failedCount: results.length - passedCount,
    allPassed: passedCount === results.length,
    results,
  };
}
