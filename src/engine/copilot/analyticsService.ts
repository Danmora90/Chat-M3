import { importLegacyModule } from '../legacyBridge.js';

export interface LeadsReportParams {
  stage?: string;
  daysBack?: number;
  allTime?: boolean;
  includeAllChats?: boolean;
  dateFrom?: string;
  dateTo?: string;
  channel?: string;
  limit?: number;
}

export interface LeadsReportItem {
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
}

export interface LeadsReportResult {
  period: { fromIso: string | null; toIso: string; daysBack: number | null; allTime: boolean };
  filters: { stage: string | null; channel: string | null; includeAllChats: boolean };
  summary: {
    totalLeads: number;
    viableCount: number;
    totalQuotedMaxCop: number;
    averageQuotedMaxCop: number;
    byStage: Record<string, number>;
    byChannel: Record<string, number>;
  };
  leads: LeadsReportItem[];
}

export async function generateCrmLeadsReport(
  params: LeadsReportParams = {},
  customDeps?: { supabaseAdmin: any }
): Promise<LeadsReportResult> {
  const supabaseAdmin =
    customDeps?.supabaseAdmin || (await importLegacyModule('services/supabase.js')).supabaseAdmin;

  const allTime = Boolean(params.allTime);
  const includeAllChats = Boolean(params.includeAllChats);
  const daysBack = allTime ? null : Math.max(1, Math.min(3650, Number(params.daysBack || 30)));
  const toDate = params.dateTo ? new Date(params.dateTo) : new Date();
  const fromDate = allTime
    ? null
    : params.dateFrom
      ? new Date(params.dateFrom)
      : new Date(toDate.getTime() - (daysBack || 30) * 24 * 60 * 60 * 1000);

  const fromIso = fromDate ? fromDate.toISOString() : null;
  const toIso = toDate.toISOString();
  const maxLimit = Math.max(1, Math.min(5000, Number(params.limit || (includeAllChats ? 2000 : 200))));

  let normalized: Array<LeadsReportItem & { isViable: boolean }> = [];

  if (includeAllChats) {
    let chatQuery = supabaseAdmin
      .from('chats')
      .select(
        `
        id,
        channel,
        funnel_stage,
        last_message_at,
        created_at,
        updated_at,
        user:users (
          display_name,
          phone_number
        ),
        projects (
          id,
          total_area_m2,
          budget_total,
          is_viable,
          valor_cotizado_min,
          valor_cotizado_max,
          estatus_embudo,
          next_action,
          updated_at
        )
      `
      )
      .order('last_message_at', { ascending: false })
      .limit(maxLimit);

    if (fromIso) {
      chatQuery = chatQuery.gte('last_message_at', fromIso);
    }
    if (params.stage) {
      chatQuery = chatQuery.eq('funnel_stage', params.stage);
    }

    const { data: chatRows, error: chatErr } = await chatQuery;
    if (chatErr) throw chatErr;

    normalized = (chatRows || [])
      .filter((row: any) => {
        if (!params.channel) return true;
        const ch = String(row.channel || 'whatsapp').toLowerCase();
        return ch === params.channel.toLowerCase();
      })
      .map((row: any) => {
        const proj = Array.isArray(row.projects) ? row.projects[0] : row.projects;
        return {
          chatId: String(row.id || ''),
          name: String(row.user?.display_name || 'Sin nombre'),
          phone: String(row.user?.phone_number || ''),
          channel: String(row.channel || 'whatsapp'),
          stage: String(row.funnel_stage || proj?.estatus_embudo || 'Sin categoría'),
          areaM2:
            proj?.total_area_m2 !== null && proj?.total_area_m2 !== undefined
              ? Number(proj.total_area_m2)
              : null,
          quotedMinCop:
            proj?.valor_cotizado_min !== null && proj?.valor_cotizado_min !== undefined
              ? Number(proj.valor_cotizado_min)
              : null,
          quotedMaxCop:
            proj?.valor_cotizado_max !== null && proj?.valor_cotizado_max !== undefined
              ? Number(proj.valor_cotizado_max)
              : null,
          nextAction: proj?.next_action || null,
          updatedAt: String(row.last_message_at || row.updated_at || row.created_at || ''),
          isViable: Boolean(proj?.is_viable),
        };
      });
  } else {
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
      .lte('updated_at', toIso)
      .order('updated_at', { ascending: false })
      .limit(maxLimit);

    if (fromIso) {
      query = query.gte('updated_at', fromIso);
    }
    if (params.stage) {
      query = query.eq('estatus_embudo', params.stage);
    }

    const { data: rows, error } = await query;
    if (error) throw error;

    normalized = (rows || [])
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
        areaM2:
          row.total_area_m2 !== null && row.total_area_m2 !== undefined
            ? Number(row.total_area_m2)
            : null,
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
  }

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
    period: { fromIso, toIso, daysBack, allTime },
    filters: { stage: params.stage || null, channel: params.channel || null, includeAllChats },
    summary: {
      totalLeads: normalized.length,
      viableCount,
      totalQuotedMaxCop,
      averageQuotedMaxCop: quotedCount > 0 ? Math.round(totalQuotedMaxCop / quotedCount) : 0,
      byStage,
      byChannel,
    },
    leads: normalized.map(({ isViable: _v, ...rest }) => rest),
  };
}
