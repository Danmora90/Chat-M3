import { importLegacyModule } from '../legacyBridge.js';

export interface LeadsReportParams {
  stage?: string;
  daysBack?: number;
  dateFrom?: string;
  dateTo?: string;
  channel?: string;
  limit?: number;
}

export interface LeadsReportResult {
  period: { fromIso: string; toIso: string; daysBack: number };
  filters: { stage: string | null; channel: string | null };
  summary: {
    totalLeads: number;
    viableCount: number;
    totalQuotedMaxCop: number;
    averageQuotedMaxCop: number;
    byStage: Record<string, number>;
    byChannel: Record<string, number>;
  };
  leads: Array<{
    chatId: string;
    name: string;
    phone: string;
    channel: string;
    stage: string;
    areaM2: number | null;
    quotedMinCop: number | null;
    quotedMaxCop: number | null;
    nextAction: string | null;
    updatedAt: string;
  }>;
}

export async function generateCrmLeadsReport(
  params: LeadsReportParams = {},
  customDeps?: { supabaseAdmin: any }
): Promise<LeadsReportResult> {
  const supabaseAdmin =
    customDeps?.supabaseAdmin || (await importLegacyModule('services/supabase.js')).supabaseAdmin;

  const daysBack = Math.max(1, Math.min(365, Number(params.daysBack || 30)));
  const toDate = params.dateTo ? new Date(params.dateTo) : new Date();
  const fromDate = params.dateFrom
    ? new Date(params.dateFrom)
    : new Date(toDate.getTime() - daysBack * 24 * 60 * 60 * 1000);

  const fromIso = fromDate.toISOString();
  const toIso = toDate.toISOString();

  let query = supabaseAdmin
    .from('projects')
    .select(
      `
      id,
      chat_id,
      total_area_m2,
      budget_total,
      is_viable,
      valor_cotizado_min,
      valor_cotizado_max,
      estatus_embudo,
      next_action,
      created_at,
      updated_at,
      chat:chats (
        id,
        channel,
        funnel_stage,
        user:users (
          display_name,
          phone_number
        )
      )
    `
    )
    .gte('updated_at', fromIso)
    .lte('updated_at', toIso)
    .order('updated_at', { ascending: false })
    .limit(Math.max(1, Math.min(500, Number(params.limit || 200))));

  if (params.stage) {
    query = query.eq('estatus_embudo', params.stage);
  }

  const { data: rows, error } = await query;
  if (error) throw error;

  const normalized = (rows || [])
    .filter((row: any) => {
      if (!params.channel) return true;
      const ch = String(row.chat?.channel || 'whatsapp').toLowerCase();
      return ch === params.channel.toLowerCase();
    })
    .map((row: any) => ({
      chatId: String(row.chat_id || row.chat?.id || ''),
      name: String(row.chat?.user?.display_name || 'Sin nombre'),
      phone: String(row.chat?.user?.phone_number || ''),
      channel: String(row.chat?.channel || 'whatsapp'),
      stage: String(row.estatus_embudo || row.chat?.funnel_stage || 'Sin etapa'),
      areaM2: row.total_area_m2 !== null && row.total_area_m2 !== undefined ? Number(row.total_area_m2) : null,
      quotedMinCop:
        row.valor_cotizado_min !== null && row.valor_cotizado_min !== undefined
          ? Number(row.valor_cotizado_min)
          : null,
      quotedMaxCop:
        row.valor_cotizado_max !== null && row.valor_cotizado_max !== undefined
          ? Number(row.valor_cotizado_max)
          : null,
      nextAction: row.next_action || null,
      updatedAt: String(row.updated_at || row.created_at || ''),
      isViable: Boolean(row.is_viable),
    }));

  const byStage: Record<string, number> = {};
  const byChannel: Record<string, number> = {};
  let viableCount = 0;
  let totalQuotedMaxCop = 0;
  let quotedCount = 0;

  for (const item of normalized) {
    byStage[item.stage] = (byStage[item.stage] || 0) + 1;
    byChannel[item.channel] = (byChannel[item.channel] || 0) + 1;
    if (item.isViable) viableCount += 1;
    if (item.quotedMaxCop && item.quotedMaxCop > 0) {
      totalQuotedMaxCop += item.quotedMaxCop;
      quotedCount += 1;
    }
  }

  return {
    period: { fromIso, toIso, daysBack },
    filters: { stage: params.stage || null, channel: params.channel || null },
    summary: {
      totalLeads: normalized.length,
      viableCount,
      totalQuotedMaxCop,
      averageQuotedMaxCop: quotedCount > 0 ? Math.round(totalQuotedMaxCop / quotedCount) : 0,
      byStage,
      byChannel,
    },
    leads: normalized.map(({ isViable: _v, ...rest }: any) => rest),
  };
}
