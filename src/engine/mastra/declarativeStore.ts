import { importLegacyModule } from '../legacyBridge.js';
import type {
  BusinessRuleRecord,
  ClientMessageSummary,
  ClientTurnContext,
  CrmStageRecord,
  DeclarativeConfig,
  PromptBlockRecord,
} from './types.js';

const CACHE_TTL_MS = 60 * 1000;

let cachedConfig: DeclarativeConfig | null = null;
let cacheExpiresAt = 0;

export function invalidateDeclarativeCache(): void {
  cachedConfig = null;
  cacheExpiresAt = 0;
}

export async function loadDeclarativeConfig(forceRefresh = false): Promise<DeclarativeConfig> {
  const now = Date.now();
  if (!forceRefresh && cachedConfig && now < cacheExpiresAt) {
    return cachedConfig;
  }

  const [{ supabaseAdmin }, systemConfigMod] = await Promise.all([
    importLegacyModule('services/supabase.js'),
    importLegacyModule('services/systemConfigService.js'),
  ]);

  const [stagesRes, blocksRes, rulesRes, bookingUrl] = await Promise.all([
    supabaseAdmin
      .from('crm_stages')
      .select('*')
      .eq('is_active', true)
      .order('sort_order', { ascending: true }),
    supabaseAdmin
      .from('agent_prompt_blocks')
      .select('*')
      .eq('is_active', true)
      .order('priority', { ascending: true }),
    supabaseAdmin
      .from('business_rules')
      .select('*')
      .eq('is_active', true)
      .order('priority', { ascending: true }),
    systemConfigMod.getSystemSetting('booking_schedule_url', forceRefresh),
  ]);

  if (stagesRes.error) throw stagesRes.error;
  if (blocksRes.error) throw blocksRes.error;
  if (rulesRes.error) throw rulesRes.error;

  const config: DeclarativeConfig = {
    stages: (stagesRes.data || []) as CrmStageRecord[],
    promptBlocks: (blocksRes.data || []) as PromptBlockRecord[],
    businessRules: (rulesRes.data || []) as BusinessRuleRecord[],
    bookingUrl: String(bookingUrl || ''),
  };

  cachedConfig = config;
  cacheExpiresAt = Date.now() + CACHE_TTL_MS;
  return config;
}

export async function loadClientTurnContext(
  chatId: string,
  userId: string,
  fallbackPhone = ''
): Promise<ClientTurnContext> {
  const { supabaseAdmin } = await importLegacyModule('services/supabase.js');

  const [userRes, chatRes, projectRes, msgsRes] = await Promise.all([
    supabaseAdmin
      .from('users')
      .select('display_name, phone_number')
      .eq('id', userId)
      .maybeSingle(),
    supabaseAdmin
      .from('chats')
      .select('id, funnel_stage, tags, channel')
      .eq('id', chatId)
      .maybeSingle(),
    supabaseAdmin
      .from('projects')
      .select(
        'id, total_area_m2, budget_total, is_viable, valor_cotizado_min, valor_cotizado_max, estatus_embudo, fecha_entrega_constructora, next_action, observaciones'
      )
      .eq('chat_id', chatId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabaseAdmin
      .from('messages')
      .select('role, content, created_at')
      .eq('chat_id', chatId)
      .order('created_at', { ascending: false })
      .limit(20),
  ]);

  const userRow = userRes.data;
  const rawName = String(userRow?.display_name || '').trim();
  const userPhone = String(userRow?.phone_number || fallbackPhone || '').trim();

  const isPlaceholderName =
    !rawName ||
    rawName === userPhone ||
    /^(INSTAGRAM|FACEBOOK)\s+User$/i.test(rawName) ||
    /^(whatsapp\s+user|cliente\s+whatsapp)$/i.test(rawName);

  const recentMessages: ClientMessageSummary[] = (msgsRes.data || [])
    .slice()
    .reverse()
    .map((m: any) => ({
      role: (m.role === 'assistant' || m.role === 'system' ? m.role : 'user') as
        | 'user'
        | 'assistant'
        | 'system',
      content: String(m.content || ''),
      createdAt: m.created_at,
    }));

  const chatRow = chatRes.data;
  const projectRow = projectRes.data || null;

  return {
    chatId,
    userId,
    userPhone,
    channel: String(chatRow?.channel || 'whatsapp'),
    registeredName: isPlaceholderName ? null : rawName,
    funnelStage: String(chatRow?.funnel_stage || projectRow?.estatus_embudo || '4 - Escribió'),
    tags: Array.isArray(chatRow?.tags) ? chatRow.tags : [],
    project: projectRow,
    recentMessages,
  };
}
