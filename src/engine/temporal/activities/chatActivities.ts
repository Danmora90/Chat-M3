import { importLegacyModule } from '../../legacyBridge.js';
import { runFelipeTurn } from '../../mastra/index.js';
import type { ProcessBufferedChatTurnInput, ProcessBufferedChatTurnResult } from '../types.js';

export interface ChatActivitiesDeps {
  supabaseAdmin: any;
  getAgent: () => Promise<any>;
  generateThreadId: (chatId: string) => string;
  saveMessage: (
    chatId: string,
    userId: string,
    role: string,
    content: string,
    metadata?: Record<string, any>,
    messageSid?: string | null
  ) => Promise<any>;
  sendWhatsAppMessage: (to: string, message: string, mediaUrl?: string | null) => Promise<{ sid?: string }>;
  sendInstagramMessage: (recipientId: string, text: string) => Promise<{ message_id?: string }>;
  sendMessengerMessage: (recipientId: string, text: string) => Promise<{ message_id?: string }>;
  extractAndSaveClientNameIfMissing: (params: {
    chatId: string;
    userId: string;
    latestUserMessage?: string;
  }) => Promise<any>;
  logger: {
    info: (msg: string, meta?: Record<string, any>) => void;
    warn: (msg: string, meta?: Record<string, any>) => void;
    error: (msg: string, meta?: Record<string, any>) => void;
  };
}

let defaultDepsPromise: Promise<ChatActivitiesDeps> | null = null;

async function getDefaultDeps(): Promise<ChatActivitiesDeps> {
  if (!defaultDepsPromise) {
    defaultDepsPromise = (async () => {
      const [
        supabaseMod,
        graphMod,
        sessionMod,
        twilioMod,
        metaMod,
        nameExtractorMod,
        loggerMod,
      ] = await Promise.all([
        importLegacyModule('services/supabase.js'),
        importLegacyModule('agent/graph.js'),
        importLegacyModule('utils/session.js'),
        importLegacyModule('services/twilio.js'),
        importLegacyModule('services/metaService.js'),
        importLegacyModule('services/nameExtractorService.js'),
        importLegacyModule('middleware/logger.js'),
      ]);

      return {
        supabaseAdmin: supabaseMod.supabaseAdmin,
        getAgent: graphMod.getAgent,
        generateThreadId: sessionMod.generateThreadId,
        saveMessage: supabaseMod.saveMessage,
        sendWhatsAppMessage: twilioMod.sendWhatsAppMessage,
        sendInstagramMessage: metaMod.sendInstagramMessage,
        sendMessengerMessage: metaMod.sendMessengerMessage,
        extractAndSaveClientNameIfMissing: nameExtractorMod.extractAndSaveClientNameIfMissing,
        logger: loggerMod.logger,
      };
    })();
  }
  return defaultDepsPromise;
}

export function createChatActivities(customDeps?: Partial<ChatActivitiesDeps>) {
  async function resolveDeps(): Promise<ChatActivitiesDeps> {
    if (
      customDeps &&
      customDeps.supabaseAdmin &&
      customDeps.getAgent &&
      customDeps.generateThreadId &&
      customDeps.saveMessage &&
      customDeps.sendWhatsAppMessage &&
      customDeps.extractAndSaveClientNameIfMissing &&
      customDeps.logger
    ) {
      return customDeps as ChatActivitiesDeps;
    }
    const base = await getDefaultDeps();
    return { ...base, ...customDeps };
  }

  return {
    async extractNameOnPausedChatActivity(input: {
      chatId: string;
      userId: string;
      combinedMessage: string;
    }): Promise<void> {
      const deps = await resolveDeps();
      await deps
        .extractAndSaveClientNameIfMissing({
          chatId: input.chatId,
          userId: input.userId,
          latestUserMessage: input.combinedMessage,
        })
        .catch(() => {});
    },

    async processBufferedChatTurnActivity(
      input: ProcessBufferedChatTurnInput
    ): Promise<ProcessBufferedChatTurnResult> {
      const deps = await resolveDeps();
      const { chatId, userPhone, userId, channel, combinedMessage, messageCount, startedAtIso } = input;

      // 1. Verificar si la IA fue pausada en BD durante la ventana de espera
      const { data: chat, error: chatErr } = await deps.supabaseAdmin
        .from('chats')
        .select('id, is_ai_paused, channel')
        .eq('id', chatId)
        .maybeSingle();

      if (chatErr || !chat) {
        deps.logger.warn('Temporal ChatActivity: Chat not found', { chatId });
        return { status: 'skipped_paused_or_human', reason: 'chat_not_found' };
      }

      if (chat.is_ai_paused) {
        deps.logger.info('Temporal ChatActivity: Cancelled because AI is paused', { chatId });
        deps
          .extractAndSaveClientNameIfMissing({
            chatId,
            userId,
            latestUserMessage: combinedMessage,
          })
          .catch(() => {});
        return { status: 'skipped_paused_or_human', reason: 'is_ai_paused' };
      }

      // 2. Verificar si un asesor humano respondió manualmente durante la espera
      const { data: recentHumanMsg } = await deps.supabaseAdmin
        .from('messages')
        .select('id, created_at, metadata')
        .eq('chat_id', chatId)
        .eq('role', 'assistant')
        .gt('created_at', startedAtIso)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (recentHumanMsg && (recentHumanMsg.metadata?.manual || recentHumanMsg.metadata?.is_human)) {
        deps.logger.info('Temporal ChatActivity: Cancelled because human advisor replied manually', {
          chatId,
          recentMessageId: recentHumanMsg.id,
        });
        deps
          .extractAndSaveClientNameIfMissing({
            chatId,
            userId,
            latestUserMessage: combinedMessage,
          })
          .catch(() => {});
        return { status: 'skipped_paused_or_human', reason: 'human_replied_during_wait' };
      }

      // 3. Invocar al agente (Mastra si USE_MASTRA_AGENT=true, LangGraph como fallback)
      const effectiveChannel = channel || chat.channel || 'whatsapp';
      const useMastra = process.env.USE_MASTRA_AGENT === 'true';

      deps.logger.info('Temporal ChatActivity: Invoking agent with aggregated messages', {
        chatId,
        messageCount,
        channel: effectiveChannel,
        engine: useMastra ? 'mastra' : 'langgraph',
      });

      let responseText = '';
      if (useMastra) {
        const mastraResult = await runFelipeTurn({
          chatId,
          userId,
          userPhone,
          messageContent: combinedMessage,
          channel: effectiveChannel,
        });
        responseText = mastraResult.reply || '';
      } else {
        const agent = await deps.getAgent();
        const threadId = deps.generateThreadId(chatId);
        const result = await agent.invoke(
          {
            messages: [{ role: 'user', content: combinedMessage }],
            userPhone,
            chatId,
            userId,
          },
          {
            configurable: {
              thread_id: threadId,
              chatId,
              userId,
            },
          }
        );
        const lastMessage = result?.messages?.[result.messages.length - 1];
        responseText = typeof lastMessage?.content === 'string' ? lastMessage.content : '';
      }

      deps
        .extractAndSaveClientNameIfMissing({
          chatId,
          userId,
          latestUserMessage: combinedMessage,
        })
        .catch(() => {});

      if (!responseText) {
        deps.logger.warn('Temporal ChatActivity: Empty response generated by agent', { chatId });
        return { status: 'empty_response' };
      }

      // 4. Enviar respuesta por el canal correspondiente
      let externalSid: string | null = null;

      if (effectiveChannel === 'instagram') {
        const res = await deps.sendInstagramMessage(userPhone, responseText);
        externalSid = res?.message_id || null;
      } else if (effectiveChannel === 'facebook') {
        const res = await deps.sendMessengerMessage(userPhone, responseText);
        externalSid = res?.message_id || null;
      } else {
        const res = await deps.sendWhatsAppMessage(userPhone, responseText);
        externalSid = res?.sid || null;
      }

      // 5. Persistir respuesta en Supabase
      await deps.saveMessage(
        chatId,
        userId,
        'assistant',
        responseText,
        {
          delayed_response: true,
          temporal_workflow: true,
          aggregated_messages_count: messageCount,
          channel: effectiveChannel,
        },
        externalSid
      );

      deps.logger.info('Temporal ChatActivity: Response delivered and persisted', {
        chatId,
        channel: effectiveChannel,
        externalSid,
      });

      return { status: 'completed' };
    },
  };
}

export type ChatActivities = ReturnType<typeof createChatActivities>;
export const chatActivities: ChatActivities = createChatActivities();
