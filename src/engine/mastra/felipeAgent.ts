import { Agent } from '@mastra/core/agent';
import { importLegacyModule } from '../legacyBridge.js';
import { loadClientTurnContext, loadDeclarativeConfig } from './declarativeStore.js';
import { validateAgentResponse } from './outputGuardrail.js';
import { compileLayeredSystemPrompt, resolveStageForContext } from './promptCompiler.js';
import { evaluateBusinessRules, extractDeterministicSignals } from './rulesEngine.js';
import { loadStageMastraTools } from './toolAdapter.js';
import type {
  ClientTurnContext,
  DeclarativeConfig,
  FelipeTurnInput,
  FelipeTurnResult,
} from './types.js';

function resolveMastraModelId(modelName?: string): `${string}/${string}` {
  const raw = (modelName || process.env.OPENAI_MODEL || 'gpt-4.1-mini').trim();
  if (raw.includes('/')) {
    return raw as `${string}/${string}`;
  }
  return `openai/${raw}`;
}

export function createFelipeAgent(params: {
  instructions: string;
  tools?: Record<string, any>;
  modelName?: string;
}) {
  return new Agent({
    id: 'felipe-mas3',
    name: 'Felipe - Asesor Arquitectónico MAS.3',
    instructions: params.instructions,
    model: resolveMastraModelId(params.modelName),
    tools: params.tools || {},
  });
}

export interface RunFelipeTurnOverrides {
  config?: DeclarativeConfig;
  clientContext?: ClientTurnContext;
  tools?: Record<string, any>;
  skipStageSync?: boolean;
  now?: Date;
  generateFn?: (params: {
    instructions: string;
    messages: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>;
    executedTools: string[];
  }) => Promise<string>;
}

async function syncRecommendedStageIfNeeded(params: {
  chatId: string;
  currentStage: string;
  recommendedStage: string;
}) {
  if (!params.recommendedStage || params.recommendedStage === params.currentStage) return;

  const [{ supabaseAdmin }, automationMod, loggerMod] = await Promise.all([
    importLegacyModule('services/supabase.js'),
    importLegacyModule('services/automationService.js'),
    importLegacyModule('middleware/logger.js'),
  ]);

  const nowIso = new Date().toISOString();
  await supabaseAdmin
    .from('chats')
    .update({ funnel_stage: params.recommendedStage, updated_at: nowIso })
    .eq('id', params.chatId);

  await supabaseAdmin
    .from('projects')
    .update({ estatus_embudo: params.recommendedStage, updated_at: nowIso })
    .eq('chat_id', params.chatId);

  loggerMod.logger.info('Felipe Mastra: Synchronized deterministic stage transition', {
    chatId: params.chatId,
    from: params.currentStage,
    to: params.recommendedStage,
  });

  await automationMod.automationService.triggerFlowForStage(params.chatId, params.recommendedStage);
}

export async function runFelipeTurn(
  input: FelipeTurnInput,
  overrides: RunFelipeTurnOverrides = {}
): Promise<FelipeTurnResult> {
  const now = overrides.now || new Date();
  const config = overrides.config || (await loadDeclarativeConfig());
  const clientContext =
    overrides.clientContext ||
    (await loadClientTurnContext(input.chatId, input.userId, input.userPhone));

  const extraction = extractDeterministicSignals(input.messageContent, now);
  const ruleOutcome = evaluateBusinessRules(
    extraction,
    config.businessRules,
    clientContext,
    now
  );

  const effectiveStageLabel = ruleOutcome.recommendedStage || clientContext.funnelStage;
  const stage = resolveStageForContext(config.stages, effectiveStageLabel);

  const compiledSystemPrompt = compileLayeredSystemPrompt({
    blocks: config.promptBlocks,
    stage,
    clientContext,
    bookingUrl: config.bookingUrl,
    ruleOutcome,
    now,
  });

  const executedTools: string[] = [];
  const { generateThreadId } = await importLegacyModule('utils/session.js');
  const threadId = generateThreadId(input.chatId);

  const tools =
    overrides.tools ||
    (await loadStageMastraTools({
      stage,
      chatId: input.chatId,
      userId: input.userId,
      threadId,
      executedTools,
    }));

  const conversationMessages: Array<{ role: 'user' | 'assistant' | 'system'; content: string }> = [
    ...clientContext.recentMessages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .slice(-16),
  ];

  const lastMsg = conversationMessages[conversationMessages.length - 1];
  if (!lastMsg || lastMsg.role !== 'user' || lastMsg.content.trim() !== input.messageContent.trim()) {
    conversationMessages.push({ role: 'user', content: input.messageContent });
  }

  const invokeModel = async (
    instructions: string,
    messages: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>
  ): Promise<string> => {
    if (overrides.generateFn) {
      return overrides.generateFn({ instructions, messages, executedTools });
    }
    const agent = createFelipeAgent({ instructions, tools });
    const result = await agent.generate(messages as any, { maxSteps: 6 });
    return String(result.text || '').trim();
  };

  let reply = await invokeModel(compiledSystemPrompt, conversationMessages);
  const activeGuardrails = config.promptBlocks.filter((b) => b.block_type === 'guardrail');

  let guardrailResult = validateAgentResponse(reply, {
    executedTools,
    activeGuardrails,
  });

  let regenerated = false;
  if (!guardrailResult.passed && guardrailResult.correctionPrompt) {
    regenerated = true;
    const retryMessages: Array<{ role: 'user' | 'assistant' | 'system'; content: string }> = [
      ...conversationMessages,
      { role: 'assistant', content: reply },
      { role: 'user', content: guardrailResult.correctionPrompt },
    ];
    reply = await invokeModel(compiledSystemPrompt, retryMessages);
    guardrailResult = validateAgentResponse(reply, {
      executedTools,
      activeGuardrails,
    });
  }

  if (!overrides.skipStageSync && ruleOutcome.recommendedStage) {
    await syncRecommendedStageIfNeeded({
      chatId: input.chatId,
      currentStage: clientContext.funnelStage,
      recommendedStage: ruleOutcome.recommendedStage,
    }).catch(() => {});
  }

  return {
    reply,
    executedTools,
    stageLabel: stage?.label || effectiveStageLabel,
    ruleOutcome,
    guardrailResult,
    regenerated,
    compiledSystemPrompt,
  };
}
