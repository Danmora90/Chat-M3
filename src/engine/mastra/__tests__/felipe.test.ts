import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  compileLayeredSystemPrompt,
  resolveStageForContext,
  runDeclarativeEvalSuite,
  runFelipeTurn,
} from '../index.js';
import type { ClientTurnContext, DeclarativeConfig } from '../types.js';

function createSeedConfig(): DeclarativeConfig {
  return {
    bookingUrl: 'https://calendar.google.com/mas3-oficial',
    stages: [
      {
        id: 'st-1',
        slug: 'no_tiene_presupuesto',
        label: '1 - No tiene presupuesto',
        sort_order: 1,
        color: '#ef4444',
        playbook_prompt: 'Responde con empatía cuando el presupuesto no alcanza.',
        allowed_tools: ['crm_sync_updater', 'solicitar_agente_humano'],
        is_system: true,
        is_active: true,
      },
      {
        id: 'st-3',
        slug: 'le_entregan_lejos',
        label: '3 - Le entregan lejos',
        sort_order: 3,
        color: '#f59e0b',
        playbook_prompt: 'Explica que por la distancia temporal los precios fluctúan.',
        allowed_tools: ['crm_sync_updater'],
        is_system: true,
        is_active: true,
      },
      {
        id: 'st-4',
        slug: 'escribio',
        label: '4 - Escribió',
        sort_order: 4,
        color: '#3b82f6',
        playbook_prompt: 'Saluda como Felipe y pide nombre, conjunto, entrega y m².',
        allowed_tools: ['update_user_display_name', 'project_quotation_calculator'],
        is_system: true,
        is_active: true,
      },
      {
        id: 'st-6',
        slug: 'lead',
        label: '6 - Lead',
        sort_order: 6,
        color: '#8b5cf6',
        playbook_prompt: 'Pide correo y foto del plano e invita a agendar por el enlace oficial.',
        allowed_tools: ['agendar_reunion', 'crm_sync_updater'],
        is_system: true,
        is_active: true,
      },
      {
        id: 'st-8',
        slug: 'agendado',
        label: '8 - Agendado',
        sort_order: 8,
        color: '#10b981',
        playbook_prompt: 'Confirma la cita agendada y pide plano o fotos previas.',
        allowed_tools: ['crm_sync_updater'],
        is_system: true,
        is_active: true,
      },
      {
        id: 'st-10',
        slug: 'cliente',
        label: '10 - Cliente',
        sort_order: 10,
        color: '#059669',
        playbook_prompt: 'Mantén atención VIP para cliente con contrato activo.',
        allowed_tools: ['register_payment_advance'],
        is_system: true,
        is_active: true,
      },
    ],
    promptBlocks: [
      {
        id: 'pb-1',
        block_key: 'identity_felipe',
        block_type: 'identity',
        title: 'Identidad del Arquitecto Felipe',
        content: 'Eres Felipe, Arquitecto Director Asesor de Mas3.',
        priority: 10,
        is_active: true,
        version: 1,
      },
      {
        id: 'pb-2',
        block_key: 'tone_bogotano',
        block_type: 'tone',
        title: 'Tono Bogotano Profesional',
        content: 'Tono bogotano cercano, elegante y conciso.',
        priority: 20,
        is_active: true,
        version: 1,
      },
      {
        id: 'pb-3',
        block_key: 'guardrail_no_m2_price',
        block_type: 'guardrail',
        title: 'Prohibición de tarifa fija por m²',
        content: 'NUNCA menciones $1.000.000 COP por m².',
        priority: 30,
        is_active: true,
        version: 1,
      },
      {
        id: 'pb-4',
        block_key: 'guardrail_no_invented_materials',
        block_type: 'guardrail',
        title: 'Cero invención de precios',
        content: 'No inventes precios ni marcas.',
        priority: 40,
        is_active: true,
        version: 1,
      },
      {
        id: 'pb-5',
        block_key: 'guardrail_human_handoff_tool',
        block_type: 'guardrail',
        title: 'Traspaso humano obligatorio con tool',
        content: 'Ejecuta solicitar_agente_humano antes de afirmar traspaso humano.',
        priority: 50,
        is_active: true,
        version: 1,
      },
      {
        id: 'pb-6',
        block_key: 'guardrail_microstep',
        block_type: 'guardrail',
        title: 'Regla del micropaso',
        content: 'Termina siempre con una pregunta clara.',
        priority: 60,
        is_active: true,
        version: 1,
      },
      {
        id: 'pb-7',
        block_key: 'guardrail_booking_link',
        block_type: 'guardrail',
        title: 'Agendamiento por enlace oficial',
        content: 'Usa agendar_reunion para compartir el enlace oficial.',
        priority: 70,
        is_active: true,
        version: 1,
      },
    ],
    businessRules: [
      {
        id: 'br-1',
        rule_key: 'entrega_lejana',
        name: 'Límite entrega lejana',
        category: 'viabilidad_tiempo',
        condition_json: { max_months_ahead: 4 },
        action_json: { set_stage: '3 - Le entregan lejos', block_quotation: true },
        priority: 10,
        is_active: true,
        version: 1,
      },
      {
        id: 'br-2',
        rule_key: 'area_minima_reunion',
        name: 'Área mínima reunión',
        category: 'calificacion_lead',
        condition_json: { min_area_m2: 30 },
        action_json: { allow_booking: true },
        priority: 20,
        is_active: true,
        version: 1,
      },
      {
        id: 'br-3',
        rule_key: 'cotizacion_rango_base',
        name: 'Fórmula cotización',
        category: 'cotizacion',
        condition_json: { applies_to: 'apartamento' },
        action_json: {
          base_per_m2_cop: 1_000_000,
          delta_min_cop: 8_000_000,
          delta_max_cop: 16_000_000,
          hide_unit_price: true,
        },
        priority: 30,
        is_active: true,
        version: 1,
      },
    ],
  };
}

describe('Phase 2 Mastra Felipe Engine & 12 Evals', () => {
  it('pasa el catálogo completo de los 12 Evals declarativos de MAS.3', () => {
    const config = createSeedConfig();
    const report = runDeclarativeEvalSuite(config);

    for (const item of report.results) {
      assert.equal(item.passed, true, `Eval fallido: ${item.id} (${item.name}) -> ${item.detail}`);
    }
    assert.equal(report.total, 12);
    assert.equal(report.passedCount, 12);
  });

  it('soporta categoría nueva dinámica sin tocar código (ej. 13 - Remodelación Comercial)', () => {
    const config = createSeedConfig();
    config.stages.push({
      id: 'st-13',
      slug: 'remodelacion_comercial',
      label: '13 - Remodelación Comercial',
      sort_order: 13,
      color: '#ec4899',
      playbook_prompt: 'Pide fotos del local comercial, área en m² y ciudad antes de pasar a asesor comercial.',
      allowed_tools: ['update_user_display_name', 'solicitar_agente_humano'],
      is_system: false,
      is_active: true,
    });

    const stage = resolveStageForContext(config.stages, '13 - Remodelación Comercial');
    assert.ok(stage);
    assert.equal(stage?.slug, 'remodelacion_comercial');

    const prompt = compileLayeredSystemPrompt({
      blocks: config.promptBlocks,
      stage,
      clientContext: {
        chatId: 'chat-com-1',
        userId: 'user-com-1',
        userPhone: '+573001112233',
        channel: 'whatsapp',
        registeredName: 'Carlos',
        funnelStage: '13 - Remodelación Comercial',
        tags: [],
        project: null,
        recentMessages: [],
      },
      bookingUrl: config.bookingUrl,
      ruleOutcome: {
        recommendedStage: null,
        blockQuotation: false,
        allowBooking: null,
        estimatedRangeCop: null,
        triggeredRules: [],
        notesForAgent: [],
      },
    });

    assert.ok(prompt.includes('Etapa activa: 13 - Remodelación Comercial'));
    assert.ok(prompt.includes('Pide fotos del local comercial'));
  });

  it('runFelipeTurn regenera automáticamente si el primer borrador viola un guardrail bloqueante', async () => {
    const config = createSeedConfig();
    const clientContext: ClientTurnContext = {
      chatId: 'chat-regen-1',
      userId: 'user-regen-1',
      userPhone: '+573009998877',
      channel: 'whatsapp',
      registeredName: 'Natalia',
      funnelStage: '4 - Escribió',
      tags: [],
      project: null,
      recentMessages: [],
    };

    let callCount = 0;
    const result = await runFelipeTurn(
      {
        chatId: 'chat-regen-1',
        userId: 'user-regen-1',
        userPhone: '+573009998877',
        messageContent: '¿Cuánto cuesta remodelar un apartamento de 50 m2?',
      },
      {
        config,
        clientContext,
        tools: {},
        skipStageSync: true,
        generateFn: async ({ messages }) => {
          callCount += 1;
          if (callCount === 1) {
            return 'Hola Natalia, el metro cuadrado cuesta $1.000.000 COP. ¿Te sirve?';
          }
          const last = messages[messages.length - 1]?.content || '';
          assert.ok(last.includes('CORRECCIÓN OBLIGATORIA DE GUARDRAILS'));
          return 'Hola Natalia, para 50 m² la inversión estimada está entre $58.000.000 y $66.000.000 COP según acabados. ¿Qué estilo te gustaría trabajar?';
        },
      }
    );

    assert.equal(callCount, 2);
    assert.equal(result.regenerated, true);
    assert.equal(result.guardrailResult.passed, true);
    assert.ok(result.reply.includes('$58.000.000 y $66.000.000 COP'));
    assert.equal(result.ruleOutcome.estimatedRangeCop?.minCop, 58_000_000);
  });
});
