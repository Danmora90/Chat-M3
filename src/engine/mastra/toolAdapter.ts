import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { importLegacyModule } from '../legacyBridge.js';
import type { CrmStageRecord } from './types.js';

export interface LoadStageToolsParams {
  stage: CrmStageRecord | null;
  chatId: string;
  userId: string;
  threadId: string;
  executedTools: string[];
}

function wrapLangChainTool(
  lcTool: any,
  context: { chatId: string; userId: string; threadId: string; executedTools: string[] }
) {
  const toolId = String(lcTool.name || 'unnamed_tool');
  const inputSchema = (lcTool.schema || z.object({})) as z.ZodType<Record<string, any>>;

  return createTool({
    id: toolId,
    description: String(lcTool.description || toolId),
    inputSchema,
    execute: async (inputData) => {
      context.executedTools.push(toolId);
      const rawOutput = await lcTool.invoke(inputData as Record<string, any>, {
        configurable: {
          chatId: context.chatId,
          userId: context.userId,
          thread_id: context.threadId,
        },
      });
      return typeof rawOutput === 'string' ? { output: rawOutput } : rawOutput;
    },
  });
}

export async function loadStageMastraTools(
  params: LoadStageToolsParams
): Promise<Record<string, any>> {
  const [
    materialMod,
    webSearchMod,
    userProfileMod,
    projectQuoterMod,
    paymentMod,
    chatTagMod,
    calendarMod,
    crmSyncMod,
    realEstateMod,
    handoffMod,
    dynamicEngineMod,
  ] = await Promise.all([
    importLegacyModule('tools/materialSearch.js'),
    importLegacyModule('tools/webSearch.js'),
    importLegacyModule('tools/userProfile.js'),
    importLegacyModule('tools/projectQuoter.js'),
    importLegacyModule('tools/paymentTools.js'),
    importLegacyModule('tools/chatTaggingTool.js'),
    importLegacyModule('tools/calendarTool.js'),
    importLegacyModule('tools/crmSyncTool.js'),
    importLegacyModule('tools/realEstateTool.js'),
    importLegacyModule('tools/humanHandoffTool.js'),
    importLegacyModule('tools/dynamicToolEngine.js'),
  ]);

  const staticLcTools = [
    materialMod.materialSearchTool,
    webSearchMod.webSearchTool,
    userProfileMod.updateUserDisplayNameTool,
    projectQuoterMod.projectQuoterTool,
    paymentMod.processPaymentTool,
    chatTagMod.updateChatTagTool,
    calendarMod.agendarReunionTool,
    crmSyncMod.crmSyncTool,
    realEstateMod.buscarProyectoInmobiliarioTool,
    handoffMod.humanHandoffTool,
  ].filter(Boolean);

  const allowedSet =
    params.stage && Array.isArray(params.stage.allowed_tools) && params.stage.allowed_tools.length > 0
      ? new Set(params.stage.allowed_tools)
      : null;

  const filteredStatic = allowedSet
    ? staticLcTools.filter((t) => allowedSet.has(t.name))
    : staticLcTools;

  // Las herramientas dinámicas activas creadas por el Copilot siempre están disponibles
  const dynamicLcTools = (await dynamicEngineMod.getActiveDynamicTools()) || [];
  const allLcTools = [...filteredStatic, ...dynamicLcTools];

  const mastraTools: Record<string, any> = {};
  for (const lcTool of allLcTools) {
    if (!lcTool?.name) continue;
    mastraTools[lcTool.name] = wrapLangChainTool(lcTool, {
      chatId: params.chatId,
      userId: params.userId,
      threadId: params.threadId,
      executedTools: params.executedTools,
    });
  }

  return mastraTools;
}
