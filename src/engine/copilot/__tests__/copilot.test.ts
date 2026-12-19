import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  applyDeclarativeChange,
  COPILOT_GUIDED_INSTRUCTIONS,
  createOrWriteGoogleSheet,
  generateCrmLeadsReport,
  generateExportableDocument,
  getDecryptedCredential,
  getExportedDocument,
  listConfigVersions,
  listIntegrationCredentialsStatus,
  previewDeclarativeChange,
  rollbackConfigVersion,
  runCopilotTurn,
  saveIntegrationCredential,
} from '../index.js';
import type { ConfigManagerDeps } from '../configManager.js';
import type { DeclarativeConfig } from '../../mastra/types.js';

function createInMemoryDb() {
  const tables: Record<string, Array<Record<string, any>>> = {
    crm_stages: [
      {
        id: 'st-4',
        slug: 'escribio',
        label: '4 - Escribió',
        sort_order: 4,
        color: '#3b82f6',
        playbook_prompt: 'Saluda como Felipe y pide datos iniciales.',
        allowed_tools: ['update_user_display_name'],
        is_system: true,
        is_active: true,
      },
      {
        id: 'st-8',
        slug: 'agendado',
        label: '8 - Agendado',
        sort_order: 8,
        color: '#10b981',
        playbook_prompt: 'Confirma cita y solicita plano.',
        allowed_tools: ['crm_sync_updater'],
        is_system: true,
        is_active: true,
      },
    ],
    agent_prompt_blocks: [
      {
        id: 'pb-1',
        block_key: 'identity_felipe',
        block_type: 'identity',
        title: 'Identidad del Arquitecto Felipe',
        content: 'Eres Felipe, arquitecto director de Mas3.',
        priority: 10,
        is_active: true,
        version: 1,
      },
      {
        id: 'pb-2',
        block_key: 'tone_bogotano',
        block_type: 'tone',
        title: 'Tono Bogotano Profesional',
        content: 'Tu tono es bogotano profesional, amable y cercano.',
        priority: 20,
        is_active: true,
        version: 1,
      },
      {
        id: 'pb-3',
        block_key: 'guardrail_no_m2_price',
        block_type: 'guardrail',
        title: 'Prohibición de tarifa fija por m²',
        content: 'Nunca menciones $1.000.000 por m².',
        priority: 30,
        is_active: true,
        version: 1,
      },
      {
        id: 'pb-4',
        block_key: 'guardrail_human_handoff_tool',
        block_type: 'guardrail',
        title: 'Traspaso humano obligatorio',
        content: 'Usa solicitar_agente_humano antes de afirmar traspaso.',
        priority: 50,
        is_active: true,
        version: 1,
      },
    ],
    business_rules: [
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
    event_automations: [],
    custom_tools: [],
    system_settings: [
      {
        key: 'booking_schedule_url',
        value: 'https://calendar.google.com/mas3-old',
      },
    ],
    config_versions: [],
    projects: [
      {
        id: 'proj-1',
        chat_id: 'chat-1',
        total_area_m2: 68,
        budget_total: 80_000_000,
        is_viable: true,
        valor_cotizado_min: 76_000_000,
        valor_cotizado_max: 84_000_000,
        estatus_embudo: '8 - Agendado',
        next_action: 'Viernes 10:00 AM',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        chat: {
          id: 'chat-1',
          channel: 'whatsapp',
          funnel_stage: '8 - Agendado',
          user: { display_name: 'Natalia Téllez', phone_number: '+573001112233' },
        },
      },
      {
        id: 'proj-2',
        chat_id: 'chat-2',
        total_area_m2: 50,
        budget_total: 60_000_000,
        is_viable: true,
        valor_cotizado_min: 58_000_000,
        valor_cotizado_max: 66_000_000,
        estatus_embudo: '4 - Escribió',
        next_action: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        chat: {
          id: 'chat-2',
          channel: 'instagram',
          funnel_stage: '4 - Escribió',
          user: { display_name: 'Carlos Ruiz', phone_number: 'ig_123' },
        },
      },
    ],
    integration_credentials: [],
  };

  function makeQuery(table: string) {
    const state: {
      filters: Array<(row: Record<string, any>) => boolean>;
      sortCol?: string;
      sortAsc: boolean;
      limitCount?: number;
      mode: 'select' | 'insert' | 'update' | 'upsert';
      payload?: any;
      conflictCol?: string;
    } = {
      filters: [],
      sortAsc: true,
      mode: 'select',
    };

    const runSelect = () => {
      let rows = (tables[table] || []).filter((r) => state.filters.every((fn) => fn(r)));
      if (state.sortCol) {
        const col = state.sortCol;
        rows = rows.slice().sort((a, b) => {
          if (a[col] === b[col]) return 0;
          return state.sortAsc ? (a[col] > b[col] ? 1 : -1) : a[col] < b[col] ? 1 : -1;
        });
      }
      if (state.limitCount !== undefined) {
        rows = rows.slice(0, state.limitCount);
      }
      return structuredClone(rows);
    };

    const builder: any = {
      select() {
        return builder;
      },
      eq(col: string, val: any) {
        state.filters.push((r) => r[col] === val);
        return builder;
      },
      gte(col: string, val: any) {
        state.filters.push((r) => String(r[col] || '') >= String(val));
        return builder;
      },
      lte(col: string, val: any) {
        state.filters.push((r) => String(r[col] || '') <= String(val));
        return builder;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        state.sortCol = col;
        state.sortAsc = opts?.ascending ?? true;
        return builder;
      },
      limit(n: number) {
        state.limitCount = n;
        return builder;
      },
      insert(payload: any) {
        state.mode = 'insert';
        state.payload = Array.isArray(payload) ? payload : [payload];
        return builder;
      },
      update(payload: any) {
        state.mode = 'update';
        state.payload = payload;
        return builder;
      },
      upsert(payload: any, opts?: { onConflict?: string }) {
        state.mode = 'upsert';
        state.payload = payload;
        state.conflictCol = opts?.onConflict;
        return builder;
      },
      async maybeSingle() {
        const res = await builder;
        return { data: res.data?.[0] || null, error: null };
      },
      async single() {
        const res = await builder;
        return { data: res.data?.[0] || res.data || null, error: null };
      },
      then(resolve: any, reject: any) {
        try {
          if (state.mode === 'select') {
            return Promise.resolve({ data: runSelect(), error: null }).then(resolve, reject);
          }
          if (state.mode === 'insert') {
            const inserted = state.payload.map((item: any) => {
              const row = {
                id: item.id || crypto.randomUUID(),
                created_at: item.created_at || new Date().toISOString(),
                ...item,
              };
              tables[table].push(row);
              return row;
            });
            return Promise.resolve({ data: inserted, error: null }).then(resolve, reject);
          }
          if (state.mode === 'update') {
            const updated: any[] = [];
            for (const row of tables[table]) {
              if (state.filters.every((fn) => fn(row))) {
                Object.assign(row, state.payload);
                updated.push(row);
              }
            }
            return Promise.resolve({ data: updated, error: null }).then(resolve, reject);
          }
          if (state.mode === 'upsert') {
            const col = state.conflictCol || 'id';
            const payload = state.payload;
            const existing = tables[table].find((r) => r[col] === payload[col]);
            if (existing) {
              Object.assign(existing, payload);
              return Promise.resolve({ data: [existing], error: null }).then(resolve, reject);
            }
            const created = {
              id: payload.id || crypto.randomUUID(),
              created_at: new Date().toISOString(),
              ...payload,
            };
            tables[table].push(created);
            return Promise.resolve({ data: [created], error: null }).then(resolve, reject);
          }
        } catch (err) {
          return Promise.reject(err).then(resolve, reject);
        }
      },
    };

    return builder;
  }

  const supabaseAdmin = { from: makeQuery };
  let cacheInvalidatedCount = 0;

  const deps: ConfigManagerDeps = {
    supabaseAdmin,
    loadDeclarativeConfig: async (): Promise<DeclarativeConfig> => ({
      stages: tables.crm_stages.filter((s) => s.is_active) as any,
      promptBlocks: tables.agent_prompt_blocks.filter((b) => b.is_active) as any,
      businessRules: tables.business_rules.filter((r) => r.is_active) as any,
      bookingUrl: String(
        tables.system_settings.find((s) => s.key === 'booking_schedule_url')?.value || ''
      ),
    }),
    invalidateDeclarativeCache: () => {
      cacheInvalidatedCount += 1;
    },
    invalidateCustomToolsCache: () => {},
    setSystemSetting: async (key: string, value: string) => {
      const existing = tables.system_settings.find((s) => s.key === key);
      if (existing) existing.value = value;
      else tables.system_settings.push({ key, value });
      return { key, value };
    },
    validateSystemSetting: (key: string, value: string) => {
      if (key === 'booking_schedule_url' && !/^https?:\/\/\S+$/i.test(value)) {
        return 'URL inválida';
      }
      return null;
    },
  };

  return {
    tables,
    supabaseAdmin,
    deps,
    getCacheInvalidatedCount: () => cacheInvalidatedCount,
  };
}

describe('Phase 3 Admin Copilot Guiado & Versionado', () => {
  it('1. Cambia el link de agenda (system_setting) con Evals 12/12 y versionado', async () => {
    const db = createInMemoryDb();
    const proposal = await previewDeclarativeChange(
      {
        entityType: 'system_setting',
        operation: 'update',
        changeSummary: 'Cambiar enlace de agenda a Cal.com',
        data: {
          key: 'booking_schedule_url',
          value: 'https://cal.com/mas3/asesoria-arquitectonica',
        },
      },
      db.deps
    );

    assert.equal(proposal.evalReport.allPassed, true);
    assert.equal(proposal.evalReport.passedCount, 12);

    const applied = await applyDeclarativeChange(
      proposal.proposalId,
      { adminId: 'admin-1', adminEmail: 'daniel@mas3.co' },
      db.deps
    );

    assert.equal(applied.applied, true);
    assert.equal(applied.versionRecord.version, 1);
    assert.equal(
      db.tables.system_settings.find((s) => s.key === 'booking_schedule_url')?.value,
      'https://cal.com/mas3/asesoria-arquitectonica'
    );
    assert.ok(db.getCacheInvalidatedCount() >= 1);
  });

  it('2. Crea una categoría nueva + flujo asociado en event_automations', async () => {
    const db = createInMemoryDb();

    const stageProposal = await previewDeclarativeChange(
      {
        entityType: 'crm_stage',
        operation: 'create',
        changeSummary: 'Crear categoría 13 - Remodelación Comercial',
        data: {
          slug: 'remodelacion_comercial',
          label: '13 - Remodelación Comercial',
          sort_order: 13,
          color: '#ec4899',
          playbook_prompt: 'Pide área del local, fotos y ciudad antes de pasar a asesor.',
          allowed_tools: ['update_user_display_name', 'solicitar_agente_humano'],
          is_active: true,
        },
      },
      db.deps
    );
    assert.equal(stageProposal.evalReport.allPassed, true);
    await applyDeclarativeChange(stageProposal.proposalId, { adminId: 'admin-1' }, db.deps);

    const flowProposal = await previewDeclarativeChange(
      {
        entityType: 'event_automation',
        operation: 'create',
        changeSummary: 'Notificar asesor al entrar a Remodelación Comercial',
        data: {
          name: 'Alerta Remodelación Comercial',
          event_type: 'stage.changed',
          filter_json: { stage: '13 - Remodelación Comercial' },
          steps: [
            {
              delay_value: 0,
              delay_unit: 'seconds',
              condition_type: 'always',
              action_type: 'notify_admin',
              action_payload: { target_phones: ['+573001112233'], message: 'Nuevo lead comercial' },
            },
          ],
          is_active: true,
        },
      },
      db.deps
    );
    await applyDeclarativeChange(flowProposal.proposalId, { adminId: 'admin-1' }, db.deps);

    assert.ok(db.tables.crm_stages.some((s) => s.slug === 'remodelacion_comercial'));
    assert.equal(db.tables.event_automations.length, 1);
    assert.equal(db.tables.event_automations[0].event_type, 'stage.changed');
  });

  it('3. Modifica regla determinista entrega_lejana (4 -> 6 meses) y detecta impacto en Eval 04', async () => {
    const db = createInMemoryDb();
    const proposal = await previewDeclarativeChange(
      {
        entityType: 'business_rule',
        operation: 'update',
        changeSummary: 'Subir límite de entrega lejana de 4 a 6 meses',
        data: {
          rule_key: 'entrega_lejana',
          condition_json: { max_months_ahead: 6 },
        },
      },
      db.deps
    );

    assert.equal(proposal.snapshotBefore?.condition_json.max_months_ahead, 4);
    assert.equal(proposal.snapshotAfter?.condition_json.max_months_ahead, 6);
    assert.equal(proposal.evalReport.total, 12);

    const applied = await applyDeclarativeChange(proposal.proposalId, { adminId: 'admin-1' }, db.deps);
    assert.equal(applied.versionRecord.snapshot_before?.condition_json.max_months_ahead, 4);
    assert.equal(applied.versionRecord.snapshot_after?.condition_json.max_months_ahead, 6);
  });

  it('4. Modifica bloque del prompt y realiza Rollback en 1 clic al estado original', async () => {
    const db = createInMemoryDb();
    const originalTone = db.tables.agent_prompt_blocks.find(
      (b) => b.block_key === 'tone_bogotano'
    )?.content;

    const proposal = await previewDeclarativeChange(
      {
        entityType: 'prompt_block',
        operation: 'update',
        changeSummary: 'Hacer el tono aún más formal para clientes VIP',
        data: {
          block_key: 'tone_bogotano',
          content: 'Tu tono es ejecutivo, sobrio y altamente formal.',
        },
      },
      db.deps
    );
    const applied = await applyDeclarativeChange(proposal.proposalId, { adminId: 'admin-1' }, db.deps);

    assert.equal(
      db.tables.agent_prompt_blocks.find((b) => b.block_key === 'tone_bogotano')?.content,
      'Tu tono es ejecutivo, sobrio y altamente formal.'
    );

    const rb = await rollbackConfigVersion(
      applied.versionRecord.id,
      { adminId: 'admin-1' },
      db.deps
    );
    assert.equal(rb.rolledBack, true);
    assert.equal(rb.versionRecord.created_via, 'rollback');
    assert.equal(
      db.tables.agent_prompt_blocks.find((b) => b.block_key === 'tone_bogotano')?.content,
      originalTone
    );

    const versions = await listConfigVersions({ entityType: 'prompt_block' }, db.deps);
    assert.equal(versions.length, 2);
  });

  it('5. Genera informe analítico de leads agendados del último mes', async () => {
    const db = createInMemoryDb();
    const report = await generateCrmLeadsReport(
      { stage: '8 - Agendado', daysBack: 30 },
      { supabaseAdmin: db.supabaseAdmin }
    );

    assert.equal(report.summary.totalLeads, 1);
    assert.equal(report.summary.byStage['8 - Agendado'], 1);
    assert.equal(report.leads[0].name, 'Natalia Téllez');
    assert.equal(report.leads[0].quotedMaxCop, 84_000_000);
  });

  it('6. Flujo guiado pregunta qué añadir, modificar o eliminar ante petición genérica', async () => {
    assert.ok(COPILOT_GUIDED_INSTRUCTIONS.includes('añadir, modificar o eliminar'));

    const res = await runCopilotTurn(
      {
        sessionId: 'test-session-guided',
        message: 'Quiero modificar el prompt de Felipe',
        adminContext: { adminId: 'admin-1', source: 'web' },
      },
      {
        generateFn: async ({ messages }) => {
          const lastUser = messages[messages.length - 1]?.content || '';
          assert.ok(lastUser.includes('modificar el prompt'));
          return '¡Claro! Cuéntame con tus palabras qué quieres añadir, modificar o eliminar en la forma como atiende Felipe.';
        },
      }
    );

    assert.equal(res.pendingProposal, null);
    assert.ok(res.reply.includes('añadir, modificar o eliminar'));
  });

  it('7. Bóveda cifrada guarda, lista sin secretos y descifra credenciales de Google', async () => {
    const db = createInMemoryDb();
    const fakeServiceAccount = JSON.stringify({
      type: 'service_account',
      project_id: 'mas3-demo',
      client_email: 'copilot-sheets@mas3-demo.iam.gserviceaccount.com',
      private_key: '-----BEGIN PRIVATE KEY-----\nFAKE_KEY_FOR_TEST\n-----END PRIVATE KEY-----\n',
    });

    const saved = await saveIntegrationCredential(
      {
        provider: 'google_workspace',
        credentialKey: 'google_service_account_json',
        label: 'Google Sheets MAS.3',
        secretValue: fakeServiceAccount,
        updatedBy: 'admin@mas3.co',
      },
      { supabaseAdmin: db.supabaseAdmin, encryptionKeyMaterial: 'test-vault-secret' }
    );

    assert.equal(saved.provider, 'google_workspace');
    assert.equal(saved.metadata.client_email, 'copilot-sheets@mas3-demo.iam.gserviceaccount.com');
    assert.ok(!JSON.stringify(saved).includes('FAKE_KEY_FOR_TEST'));

    const statusList = await listIntegrationCredentialsStatus('google_workspace', {
      supabaseAdmin: db.supabaseAdmin,
    });
    assert.equal(statusList.length, 1);
    assert.ok(!JSON.stringify(statusList).includes('FAKE_KEY_FOR_TEST'));

    const decrypted = await getDecryptedCredential(
      'google_workspace',
      'google_service_account_json',
      { supabaseAdmin: db.supabaseAdmin, encryptionKeyMaterial: 'test-vault-secret' }
    );
    assert.ok(decrypted?.secret.includes('FAKE_KEY_FOR_TEST'));
  });

  it('8. Google Sheets devuelve missingCredentials sin credenciales y escribe cuando hay cliente válido', async () => {
    const db = createInMemoryDb();
    const missing = await createOrWriteGoogleSheet(
      {
        title: 'Reporte Leads MAS.3',
        headers: ['Nombre', 'Etapa'],
        rows: [['Daniel', '8 - Agendado']],
      },
      { vaultDeps: { supabaseAdmin: db.supabaseAdmin } }
    );
    assert.equal(missing.ok, false);
    if (!missing.ok) {
      assert.equal(missing.missingCredentials, true);
    }

    const written = await createOrWriteGoogleSheet(
      {
        title: 'Reporte Leads MAS.3',
        sheetName: 'Leads',
        headers: ['Nombre', 'Etapa'],
        rows: [['Daniel', '8 - Agendado']],
        shareWithEmail: 'admin@mas3.co',
      },
      {
        googleClients: {
          authSource: 'test_mock',
          clientEmail: 'copilot@mas3.iam.gserviceaccount.com',
          sheets: {
            spreadsheets: {
              create: async () => ({
                data: {
                  spreadsheetId: 'sheet-123',
                  spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-123/edit',
                  properties: { title: 'Reporte Leads MAS.3' },
                },
              }),
              values: {
                update: async () => ({ data: { updatedRows: 2 } }),
              },
            },
          },
          drive: {
            permissions: {
              create: async () => ({ data: { id: 'perm-1' } }),
            },
          },
        },
      }
    );

    assert.equal(written.ok, true);
    if (written.ok) {
      assert.equal(written.spreadsheetId, 'sheet-123');
      assert.equal(written.rowsWritten, 1);
      assert.equal(written.sharedWithEmail, 'admin@mas3.co');
    }
  });

  it('9. Genera y recupera archivos descargables en CSV, DOCX, PDF y PPTX', async () => {
    const sample = {
      title: 'Reporte Completo Chats MAS.3',
      subtitle: 'Clasificado por canal y categoría',
      headers: ['Canal', 'Categoría', 'Nombre', 'Teléfono'],
      rows: [
        ['whatsapp', '8 - Agendado', 'Daniel Mora', '+573197595613'],
        ['instagram', '4 - Escribió', 'Laura Gómez', 'ig_9988'],
      ],
      sections: [{ heading: 'Resumen', body: 'Total: 2 contactos' }],
    };

    for (const fmt of ['csv', 'docx', 'pdf', 'pptx'] as const) {
      const meta = await generateExportableDocument({ ...sample, format: fmt });
      assert.equal(meta.format, fmt);
      assert.ok(meta.filename.endsWith(`.${fmt}`));
      assert.ok(meta.sizeBytes > 20);
      assert.ok(meta.downloadPath.includes(meta.exportId));

      const stored = getExportedDocument(meta.exportId);
      assert.ok(stored !== null);
      assert.equal(stored?.buffer.byteLength, meta.sizeBytes);
      if (fmt === 'csv') {
        assert.ok(stored?.buffer.toString('utf8').includes('Daniel Mora'));
      }
      if (fmt === 'pdf') {
        assert.equal(stored?.buffer.subarray(0, 4).toString('utf8'), '%PDF');
      }
    }
  });
});
