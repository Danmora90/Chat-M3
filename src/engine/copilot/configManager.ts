import crypto from 'node:crypto';
import { importLegacyModule } from '../legacyBridge.js';
import { invalidateDeclarativeCache, loadDeclarativeConfig } from '../mastra/declarativeStore.js';
import { runDeclarativeEvalSuite } from '../mastra/evals/felipeEvals.js';
import type { DeclarativeConfig } from '../mastra/types.js';
import {
  BusinessRuleDataSchema,
  CrmStageDataSchema,
  CustomToolDataSchema,
  DeclarativeChangeSchema,
  EventAutomationDataSchema,
  PromptBlockDataSchema,
  type DeclarativeChangeInput,
} from './schemas.js';
import type {
  AdminActorContext,
  ChangeProposal,
  ConfigVersionRecord,
  DeclarativeEntityType,
} from './types.js';

const PROPOSAL_TTL_MS = 30 * 60 * 1000;
const pendingProposals = new Map<string, ChangeProposal>();

export interface ConfigManagerDeps {
  supabaseAdmin: any;
  loadDeclarativeConfig: (forceRefresh?: boolean) => Promise<DeclarativeConfig>;
  invalidateDeclarativeCache: () => void;
  invalidateCustomToolsCache: () => void;
  resetAgentInstance: () => void;
  setSystemSetting: (key: string, value: string, updatedBy?: string) => Promise<any>;
  validateSystemSetting?: (key: string, value: string) => string | null;
}

let defaultDepsPromise: Promise<ConfigManagerDeps> | null = null;

async function getDefaultDeps(): Promise<ConfigManagerDeps> {
  if (!defaultDepsPromise) {
    defaultDepsPromise = (async () => {
      const [supabaseMod, sysConfigMod, dynamicEngineMod, graphMod] = await Promise.all([
        importLegacyModule('services/supabase.js'),
        importLegacyModule('services/systemConfigService.js'),
        importLegacyModule('tools/dynamicToolEngine.js'),
        importLegacyModule('agent/graph.js'),
      ]);

      return {
        supabaseAdmin: supabaseMod.supabaseAdmin,
        loadDeclarativeConfig,
        invalidateDeclarativeCache,
        invalidateCustomToolsCache: dynamicEngineMod.invalidateCustomToolsCache,
        resetAgentInstance: graphMod.resetAgentInstance,
        setSystemSetting: sysConfigMod.setSystemSetting,
        validateSystemSetting: (key: string, value: string) => {
          const spec = sysConfigMod.ALLOWED_SYSTEM_SETTINGS?.[key];
          return spec ? spec.validate(value) : `Configuración no permitida: ${key}`;
        },
      };
    })();
  }
  return defaultDepsPromise;
}

async function resolveDeps(overrides?: Partial<ConfigManagerDeps>): Promise<ConfigManagerDeps> {
  if (
    overrides?.supabaseAdmin &&
    overrides.loadDeclarativeConfig &&
    overrides.invalidateDeclarativeCache &&
    overrides.setSystemSetting
  ) {
    return {
      invalidateCustomToolsCache: () => {},
      resetAgentInstance: () => {},
      ...overrides,
    } as ConfigManagerDeps;
  }
  const base = await getDefaultDeps();
  return { ...base, ...overrides };
}

function pruneExpiredProposals() {
  const now = Date.now();
  for (const [id, p] of pendingProposals.entries()) {
    if (p.expiresAtMs < now) {
      pendingProposals.delete(id);
    }
  }
}

export function getPendingProposal(proposalId: string): ChangeProposal | null {
  pruneExpiredProposals();
  return pendingProposals.get(proposalId) || null;
}

export function rejectPendingProposal(proposalId: string): boolean {
  return pendingProposals.delete(proposalId);
}

function cloneConfig(cfg: DeclarativeConfig): DeclarativeConfig {
  return {
    stages: cfg.stages.map((s) => ({ ...s, allowed_tools: [...(s.allowed_tools || [])] })),
    promptBlocks: cfg.promptBlocks.map((b) => ({ ...b })),
    businessRules: cfg.businessRules.map((r) => ({
      ...r,
      condition_json: { ...(r.condition_json || {}) },
      action_json: { ...(r.action_json || {}) },
    })),
    bookingUrl: cfg.bookingUrl,
  };
}

function resolveEntityKey(parsed: DeclarativeChangeInput): string {
  switch (parsed.entityType) {
    case 'crm_stage':
      return parsed.data.slug;
    case 'prompt_block':
      return parsed.data.block_key;
    case 'business_rule':
      return parsed.data.rule_key;
    case 'event_automation':
      return String(parsed.data.id || parsed.data.name || 'new_automation');
    case 'custom_tool':
      return parsed.data.name;
    case 'system_setting':
      return parsed.data.key;
  }
}

async function fetchExistingSnapshot(
  parsed: DeclarativeChangeInput,
  deps: ConfigManagerDeps
): Promise<Record<string, any> | null> {
  const { supabaseAdmin } = deps;
  if (parsed.entityType === 'crm_stage') {
    const { data } = await supabaseAdmin
      .from('crm_stages')
      .select('*')
      .eq('slug', parsed.data.slug)
      .maybeSingle();
    return data || null;
  }
  if (parsed.entityType === 'prompt_block') {
    const { data } = await supabaseAdmin
      .from('agent_prompt_blocks')
      .select('*')
      .eq('block_key', parsed.data.block_key)
      .maybeSingle();
    return data || null;
  }
  if (parsed.entityType === 'business_rule') {
    const { data } = await supabaseAdmin
      .from('business_rules')
      .select('*')
      .eq('rule_key', parsed.data.rule_key)
      .maybeSingle();
    return data || null;
  }
  if (parsed.entityType === 'event_automation') {
    const query = supabaseAdmin.from('event_automations').select('*');
    const { data } = parsed.data.id
      ? await query.eq('id', parsed.data.id).maybeSingle()
      : parsed.data.name
      ? await query.eq('name', parsed.data.name).maybeSingle()
      : { data: null };
    return data || null;
  }
  if (parsed.entityType === 'custom_tool') {
    const { data } = await supabaseAdmin
      .from('custom_tools')
      .select('*')
      .eq('name', parsed.data.name)
      .maybeSingle();
    return data || null;
  }
  if (parsed.entityType === 'system_setting') {
    const { data } = await supabaseAdmin
      .from('system_settings')
      .select('*')
      .eq('key', parsed.data.key)
      .maybeSingle();
    return data || { key: parsed.data.key, value: null };
  }
  return null;
}

function buildSimulatedResult(
  parsed: DeclarativeChangeInput,
  existing: Record<string, any> | null,
  currentConfig: DeclarativeConfig
): {
  snapshotAfter: Record<string, any> | null;
  simulatedConfig: DeclarativeConfig;
  warnings: string[];
} {
  const simulated = cloneConfig(currentConfig);
  const warnings: string[] = [];
  let snapshotAfter: Record<string, any> | null = null;

  if (parsed.operation !== 'create' && !existing && parsed.entityType !== 'system_setting') {
    throw new Error(
      `No existe el registro "${resolveEntityKey(parsed)}" en ${parsed.entityType} para ${parsed.operation}.`
    );
  }

  if (parsed.entityType === 'crm_stage') {
    if (parsed.operation === 'delete') {
      if (existing?.is_system) {
        warnings.push('Estás desactivando una etapa base del sistema.');
      }
      snapshotAfter = existing ? { ...existing, is_active: false } : null;
      simulated.stages = simulated.stages.filter((s) => s.slug !== parsed.data.slug);
    } else {
      const merged = CrmStageDataSchema.parse({ ...(existing || {}), ...parsed.data });
      snapshotAfter = merged;
      const idx = simulated.stages.findIndex((s) => s.slug === merged.slug);
      const record = {
        id: existing?.id || `sim-${merged.slug}`,
        is_system: existing?.is_system ?? false,
        ...merged,
      };
      if (idx >= 0) {
        if (record.is_active) simulated.stages[idx] = record;
        else simulated.stages.splice(idx, 1);
      } else if (record.is_active) {
        simulated.stages.push(record);
      }
    }
  } else if (parsed.entityType === 'prompt_block') {
    if (parsed.operation === 'delete') {
      if (existing?.block_type === 'guardrail') {
        warnings.push('Estás desactivando una regla de seguridad (guardrail) de Felipe.');
      }
      snapshotAfter = existing ? { ...existing, is_active: false } : null;
      simulated.promptBlocks = simulated.promptBlocks.filter((b) => b.block_key !== parsed.data.block_key);
    } else {
      const merged = PromptBlockDataSchema.parse({ ...(existing || {}), ...parsed.data });
      if (merged.block_type === 'guardrail' && merged.is_active === false) {
        warnings.push('Desactivar un guardrail reduce la protección de respuestas de Felipe.');
      }
      snapshotAfter = { ...merged, version: (existing?.version || 0) + 1 };
      const idx = simulated.promptBlocks.findIndex((b) => b.block_key === merged.block_key);
      const record = {
        id: existing?.id || `sim-${merged.block_key}`,
        version: (existing?.version || 0) + 1,
        ...merged,
      };
      if (idx >= 0) {
        if (record.is_active) simulated.promptBlocks[idx] = record;
        else simulated.promptBlocks.splice(idx, 1);
      } else if (record.is_active) {
        simulated.promptBlocks.push(record);
      }
    }
  } else if (parsed.entityType === 'business_rule') {
    if (parsed.operation === 'delete') {
      warnings.push('Estás desactivando una regla de negocio determinista.');
      snapshotAfter = existing ? { ...existing, is_active: false } : null;
      simulated.businessRules = simulated.businessRules.filter((r) => r.rule_key !== parsed.data.rule_key);
    } else {
      const merged = BusinessRuleDataSchema.parse({ ...(existing || {}), ...parsed.data });
      snapshotAfter = { ...merged, version: (existing?.version || 0) + 1 };
      const idx = simulated.businessRules.findIndex((r) => r.rule_key === merged.rule_key);
      const record = {
        id: existing?.id || `sim-${merged.rule_key}`,
        version: (existing?.version || 0) + 1,
        ...merged,
      };
      if (idx >= 0) {
        if (record.is_active) simulated.businessRules[idx] = record;
        else simulated.businessRules.splice(idx, 1);
      } else if (record.is_active) {
        simulated.businessRules.push(record);
      }
    }
  } else if (parsed.entityType === 'event_automation') {
    if (parsed.operation === 'delete') {
      snapshotAfter = existing ? { ...existing, is_active: false } : null;
    } else {
      const merged = EventAutomationDataSchema.parse({ ...(existing || {}), ...parsed.data });
      snapshotAfter = { ...merged, version: (existing?.version || 0) + 1 };
    }
  } else if (parsed.entityType === 'custom_tool') {
    if (parsed.operation === 'delete') {
      snapshotAfter = existing ? { ...existing, is_active: false } : null;
    } else {
      const merged = CustomToolDataSchema.parse({ ...(existing || {}), ...parsed.data });
      snapshotAfter = merged;
    }
  } else if (parsed.entityType === 'system_setting') {
    snapshotAfter = { key: parsed.data.key, value: parsed.data.value };
    if (parsed.data.key === 'booking_schedule_url') {
      simulated.bookingUrl = parsed.data.value;
    }
  }

  return { snapshotAfter, simulatedConfig: simulated, warnings };
}

function buildHumanPreview(params: {
  parsed: DeclarativeChangeInput;
  snapshotBefore: Record<string, any> | null;
  snapshotAfter: Record<string, any> | null;
  evalReport: ReturnType<typeof runDeclarativeEvalSuite>;
  warnings: string[];
}): string {
  const { parsed, evalReport, warnings } = params;
  const lines = [
    `• Cambio propuesto: ${parsed.changeSummary}`,
    `• Tipo / Destino: ${parsed.entityType} (${parsed.operation}) -> ${resolveEntityKey(parsed)}`,
    `• Pruebas automáticas (Evals): ${evalReport.passedCount}/${evalReport.total} pasaron`,
  ];

  if (!evalReport.allPassed) {
    const failed = evalReport.results.filter((r) => !r.passed).map((r) => r.name);
    lines.push(`• Atención - Evals afectados: ${failed.join(', ')}`);
  }
  if (warnings.length > 0) {
    lines.push(`• Advertencias: ${warnings.join(' | ')}`);
  }
  return lines.join('\n');
}

export async function previewDeclarativeChange(
  rawInput: unknown,
  depOverrides?: Partial<ConfigManagerDeps>
): Promise<ChangeProposal> {
  pruneExpiredProposals();
  const parsed = DeclarativeChangeSchema.parse(rawInput);
  const deps = await resolveDeps(depOverrides);

  if (parsed.entityType === 'system_setting' && deps.validateSystemSetting) {
    const err = deps.validateSystemSetting(parsed.data.key, parsed.data.value);
    if (err) {
      throw new Error(err);
    }
  }

  const [currentConfig, rawSnapshotBefore] = await Promise.all([
    deps.loadDeclarativeConfig(true),
    fetchExistingSnapshot(parsed, deps),
  ]);
  const snapshotBefore = rawSnapshotBefore ? structuredClone(rawSnapshotBefore) : null;

  const { snapshotAfter, simulatedConfig, warnings } = buildSimulatedResult(
    parsed,
    snapshotBefore,
    currentConfig
  );

  const evalReport = runDeclarativeEvalSuite(simulatedConfig);
  if (!evalReport.allPassed) {
    const failedNames = evalReport.results
      .filter((r) => !r.passed)
      .map((r) => `${r.id}: ${r.detail}`);
    warnings.push(`Algunos escenarios de verificación reportaron cambios: ${failedNames.join('; ')}`);
  }

  const proposalId = crypto.randomUUID();
  const proposal: ChangeProposal = {
    proposalId,
    entityType: parsed.entityType,
    operation: parsed.operation,
    entityKeyOrId: resolveEntityKey(parsed),
    changeSummary: parsed.changeSummary,
    humanPreview: buildHumanPreview({
      parsed,
      snapshotBefore,
      snapshotAfter,
      evalReport,
      warnings,
    }),
    snapshotBefore: snapshotBefore ? structuredClone(snapshotBefore) : null,
    snapshotAfter: snapshotAfter ? structuredClone(snapshotAfter) : null,
    evalReport,
    warnings,
    payload: parsed as Record<string, any>,
    createdAtIso: new Date().toISOString(),
    expiresAtMs: Date.now() + PROPOSAL_TTL_MS,
  };

  pendingProposals.set(proposalId, proposal);
  return proposal;
}

async function getNextEntityVersion(
  supabaseAdmin: any,
  entityType: DeclarativeEntityType,
  entityId: string
): Promise<number> {
  const { data } = await supabaseAdmin
    .from('config_versions')
    .select('version')
    .eq('entity_type', entityType)
    .eq('entity_id', entityId)
    .order('version', { ascending: false })
    .limit(1)
    .maybeSingle();
  return Number(data?.version || 0) + 1;
}

function invalidateAllRuntimeCaches(deps: ConfigManagerDeps) {
  deps.invalidateDeclarativeCache();
  deps.invalidateCustomToolsCache();
  deps.resetAgentInstance();
}

export async function applyDeclarativeChange(
  proposalOrId: string | ChangeProposal,
  actor: AdminActorContext = {},
  depOverrides?: Partial<ConfigManagerDeps> & { createdVia?: ConfigVersionRecord['created_via'] }
): Promise<{ applied: true; entityId: string; versionRecord: ConfigVersionRecord }> {
  const deps = await resolveDeps(depOverrides);
  const proposal =
    typeof proposalOrId === 'string' ? getPendingProposal(proposalOrId) : proposalOrId;

  if (!proposal) {
    throw new Error('La propuesta no existe o expiró. Genera una nueva previsualización primero.');
  }

  const { supabaseAdmin } = deps;
  const nowIso = new Date().toISOString();
  const createdBy = actor.adminId || null;
  let entityId = proposal.entityKeyOrId;
  const afterData = proposal.snapshotAfter || {};

  if (proposal.entityType === 'crm_stage') {
    if (proposal.operation === 'delete') {
      await supabaseAdmin
        .from('crm_stages')
        .update({ is_active: false, updated_at: nowIso })
        .eq('slug', proposal.entityKeyOrId);
    } else {
      const row = {
        slug: afterData.slug,
        label: afterData.label,
        description: afterData.description ?? null,
        sort_order: afterData.sort_order ?? 50,
        color: afterData.color ?? '#64748b',
        playbook_prompt: afterData.playbook_prompt ?? '',
        allowed_tools: afterData.allowed_tools ?? [],
        is_active: afterData.is_active ?? true,
        updated_at: nowIso,
      };
      const { data, error } = await supabaseAdmin
        .from('crm_stages')
        .upsert(row, { onConflict: 'slug' })
        .select('id, slug')
        .single();
      if (error) throw error;
      entityId = String(data?.slug || row.slug);
    }
  } else if (proposal.entityType === 'prompt_block') {
    if (proposal.operation === 'delete') {
      await supabaseAdmin
        .from('agent_prompt_blocks')
        .update({ is_active: false, updated_by: createdBy, updated_at: nowIso })
        .eq('block_key', proposal.entityKeyOrId);
    } else {
      const row = {
        block_key: afterData.block_key,
        block_type: afterData.block_type,
        title: afterData.title,
        content: afterData.content,
        priority: afterData.priority ?? 100,
        is_active: afterData.is_active ?? true,
        version: afterData.version ?? 1,
        updated_by: createdBy,
        updated_at: nowIso,
      };
      const { data, error } = await supabaseAdmin
        .from('agent_prompt_blocks')
        .upsert(row, { onConflict: 'block_key' })
        .select('id, block_key')
        .single();
      if (error) throw error;
      entityId = String(data?.block_key || row.block_key);
    }
  } else if (proposal.entityType === 'business_rule') {
    if (proposal.operation === 'delete') {
      await supabaseAdmin
        .from('business_rules')
        .update({ is_active: false, updated_by: createdBy, updated_at: nowIso })
        .eq('rule_key', proposal.entityKeyOrId);
    } else {
      const row = {
        rule_key: afterData.rule_key,
        name: afterData.name,
        category: afterData.category || 'general',
        description: afterData.description ?? null,
        condition_json: afterData.condition_json ?? {},
        action_json: afterData.action_json ?? {},
        priority: afterData.priority ?? 100,
        is_active: afterData.is_active ?? true,
        version: afterData.version ?? 1,
        updated_by: createdBy,
        updated_at: nowIso,
      };
      const { data, error } = await supabaseAdmin
        .from('business_rules')
        .upsert(row, { onConflict: 'rule_key' })
        .select('id, rule_key')
        .single();
      if (error) throw error;
      entityId = String(data?.rule_key || row.rule_key);
    }
  } else if (proposal.entityType === 'event_automation') {
    if (proposal.operation === 'delete' && proposal.snapshotBefore?.id) {
      await supabaseAdmin
        .from('event_automations')
        .update({ is_active: false, updated_at: nowIso })
        .eq('id', proposal.snapshotBefore.id);
      entityId = String(proposal.snapshotBefore.id);
    } else if (proposal.snapshotBefore?.id) {
      const { data, error } = await supabaseAdmin
        .from('event_automations')
        .update({
          name: afterData.name,
          description: afterData.description ?? null,
          event_type: afterData.event_type,
          filter_json: afterData.filter_json ?? {},
          steps: afterData.steps ?? [],
          is_active: afterData.is_active ?? true,
          version: afterData.version ?? 1,
          updated_at: nowIso,
        })
        .eq('id', proposal.snapshotBefore.id)
        .select('*')
        .single();
      if (error) throw error;
      entityId = String(data?.id || proposal.snapshotBefore.id);
    } else {
      const { data, error } = await supabaseAdmin
        .from('event_automations')
        .insert({
          name: afterData.name,
          description: afterData.description ?? null,
          event_type: afterData.event_type,
          filter_json: afterData.filter_json ?? {},
          steps: afterData.steps ?? [],
          is_active: afterData.is_active ?? true,
          version: 1,
          created_by: createdBy,
          updated_at: nowIso,
        })
        .select('*')
        .single();
      if (error) throw error;
      entityId = String(data?.id || afterData.name);
    }
  } else if (proposal.entityType === 'custom_tool') {
    if (proposal.operation === 'delete') {
      await supabaseAdmin
        .from('custom_tools')
        .update({ is_active: false, updated_at: nowIso })
        .eq('name', proposal.entityKeyOrId);
    } else {
      const { error } = await supabaseAdmin.from('custom_tools').upsert(
        {
          name: afterData.name,
          display_name: afterData.display_name,
          description: afterData.description,
          tool_type: afterData.tool_type,
          parameters: afterData.parameters ?? [],
          execution_config: afterData.execution_config ?? {},
          is_active: afterData.is_active ?? true,
          created_by: createdBy,
          updated_at: nowIso,
        },
        { onConflict: 'name' }
      );
      if (error) throw error;
      entityId = String(afterData.name);
    }
  } else if (proposal.entityType === 'system_setting') {
    await deps.setSystemSetting(
      afterData.key,
      String(afterData.value ?? ''),
      actor.adminEmail || actor.adminId || 'admin_copilot'
    );
    entityId = String(afterData.key);
  }

  const nextVersion = await getNextEntityVersion(supabaseAdmin, proposal.entityType, entityId);
  const { data: versionRow, error: verErr } = await supabaseAdmin
    .from('config_versions')
    .insert({
      entity_type: proposal.entityType,
      entity_id: entityId,
      version: nextVersion,
      snapshot_before: proposal.snapshotBefore,
      snapshot_after: afterData,
      change_summary: proposal.changeSummary,
      eval_report: proposal.evalReport,
      created_by: createdBy,
      created_via: depOverrides?.createdVia || 'copilot',
    })
    .select('*')
    .single();

  if (verErr) throw verErr;

  pendingProposals.delete(proposal.proposalId);
  invalidateAllRuntimeCaches(deps);

  return {
    applied: true,
    entityId,
    versionRecord: versionRow as ConfigVersionRecord,
  };
}

export async function rollbackConfigVersion(
  versionId: string,
  actor: AdminActorContext = {},
  depOverrides?: Partial<ConfigManagerDeps>
): Promise<{ rolledBack: true; versionRecord: ConfigVersionRecord }> {
  const deps = await resolveDeps(depOverrides);
  const { supabaseAdmin } = deps;

  const { data: targetVersion, error } = await supabaseAdmin
    .from('config_versions')
    .select('*')
    .eq('id', versionId)
    .maybeSingle();

  if (error || !targetVersion) {
    throw new Error(`No se encontró la versión ${versionId} para revertir.`);
  }

  const entityType = targetVersion.entity_type as DeclarativeEntityType;
  const entityId = String(targetVersion.entity_id);
  const before = targetVersion.snapshot_before as Record<string, any> | null;
  const nowIso = new Date().toISOString();

  if (!before) {
    // Fue una creación: desactivamos el registro creado
    if (entityType === 'crm_stage') {
      await supabaseAdmin.from('crm_stages').update({ is_active: false, updated_at: nowIso }).eq('slug', entityId);
    } else if (entityType === 'prompt_block') {
      await supabaseAdmin.from('agent_prompt_blocks').update({ is_active: false, updated_at: nowIso }).eq('block_key', entityId);
    } else if (entityType === 'business_rule') {
      await supabaseAdmin.from('business_rules').update({ is_active: false, updated_at: nowIso }).eq('rule_key', entityId);
    } else if (entityType === 'event_automation') {
      await supabaseAdmin.from('event_automations').update({ is_active: false, updated_at: nowIso }).eq('id', entityId);
    } else if (entityType === 'custom_tool') {
      await supabaseAdmin.from('custom_tools').update({ is_active: false, updated_at: nowIso }).eq('name', entityId);
    }
  } else {
    if (entityType === 'system_setting') {
      await deps.setSystemSetting(
        before.key || entityId,
        String(before.value ?? ''),
        actor.adminEmail || 'rollback'
      );
    } else if (entityType === 'crm_stage') {
      await supabaseAdmin.from('crm_stages').upsert({ ...before, updated_at: nowIso }, { onConflict: 'slug' });
    } else if (entityType === 'prompt_block') {
      await supabaseAdmin.from('agent_prompt_blocks').upsert({ ...before, updated_at: nowIso }, { onConflict: 'block_key' });
    } else if (entityType === 'business_rule') {
      await supabaseAdmin.from('business_rules').upsert({ ...before, updated_at: nowIso }, { onConflict: 'rule_key' });
    } else if (entityType === 'event_automation') {
      await supabaseAdmin.from('event_automations').upsert({ ...before, updated_at: nowIso }, { onConflict: 'id' });
    } else if (entityType === 'custom_tool') {
      await supabaseAdmin.from('custom_tools').upsert({ ...before, updated_at: nowIso }, { onConflict: 'name' });
    }
  }

  const nextVersion = await getNextEntityVersion(supabaseAdmin, entityType, entityId);
  const { data: rollbackRow, error: rbErr } = await supabaseAdmin
    .from('config_versions')
    .insert({
      entity_type: entityType,
      entity_id: entityId,
      version: nextVersion,
      snapshot_before: targetVersion.snapshot_after,
      snapshot_after: before || { is_active: false, rolled_back_from: targetVersion.version },
      change_summary: `Rollback de v${targetVersion.version}: ${targetVersion.change_summary}`,
      eval_report: null,
      created_by: actor.adminId || null,
      created_via: 'rollback',
    })
    .select('*')
    .single();

  if (rbErr) throw rbErr;

  invalidateAllRuntimeCaches(deps);

  return {
    rolledBack: true,
    versionRecord: rollbackRow as ConfigVersionRecord,
  };
}

export async function listConfigVersions(
  filters: { entityType?: DeclarativeEntityType; limit?: number } = {},
  depOverrides?: Partial<ConfigManagerDeps>
): Promise<ConfigVersionRecord[]> {
  const deps = await resolveDeps(depOverrides);
  let query = deps.supabaseAdmin
    .from('config_versions')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(filters.limit ?? 30);

  if (filters.entityType) {
    query = query.eq('entity_type', filters.entityType);
  }

  const { data, error } = await query;
  if (error) throw error;
  return (data || []) as ConfigVersionRecord[];
}
