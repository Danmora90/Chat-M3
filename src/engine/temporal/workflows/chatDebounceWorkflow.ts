import {
  condition,
  defineQuery,
  defineSignal,
  proxyActivities,
  setHandler,
} from '@temporalio/workflow';
import type { ChatActivities } from '../activities/chatActivities.js';
import type {
  ChatDebounceInput,
  ChatDebounceResult,
  ChatDebounceState,
  DebouncedMessagePayload,
} from '../types.js';

export const newMessageSignal = defineSignal<[DebouncedMessagePayload]>('newMessage');
export const humanPausedSignal = defineSignal<[string?]>('humanPaused');
export const debounceStateQuery = defineQuery<ChatDebounceState>('debounceState');

const { processBufferedChatTurnActivity, extractNameOnPausedChatActivity } =
  proxyActivities<ChatActivities>({
    startToCloseTimeout: '2 minutes',
    retry: {
      initialInterval: '2 seconds',
      backoffCoefficient: 2,
      maximumAttempts: 3,
    },
  });

export async function chatDebounceWorkflow(input: ChatDebounceInput): Promise<ChatDebounceResult> {
  const bufferedMessages: DebouncedMessagePayload[] = input.initialMessage ? [input.initialMessage] : [];
  const startedAtIso = input.initialMessage?.receivedAtIso || new Date().toISOString();
  let isPaused = false;
  let pauseReason: string | undefined;

  setHandler(newMessageSignal, (msg) => {
    if (!isPaused && msg?.messageContent) {
      bufferedMessages.push(msg);
    }
  });

  setHandler(humanPausedSignal, (reason) => {
    isPaused = true;
    pauseReason = reason || 'human_handoff';
  });

  setHandler(debounceStateQuery, () => ({
    chatId: input.chatId,
    bufferedMessages,
    isPaused,
    pauseReason,
    startedAtIso,
  }));

  const waitMs = Math.max(100, input.delayMs || 60_000);
  const pausedDuringWait = await condition(() => isPaused, waitMs);

  const combinedMessage = bufferedMessages.map((m) => m.messageContent).join('\n');

  if (pausedDuringWait || isPaused) {
    await extractNameOnPausedChatActivity({
      chatId: input.chatId,
      userId: input.userId,
      combinedMessage,
    });
    return {
      status: 'cancelled_human_handoff',
      messageCount: bufferedMessages.length,
      reason: pauseReason || 'human_handoff',
    };
  }

  const outcome = await processBufferedChatTurnActivity({
    chatId: input.chatId,
    userPhone: input.userPhone,
    userId: input.userId,
    channel: input.channel || 'whatsapp',
    combinedMessage,
    messageCount: bufferedMessages.length,
    startedAtIso,
  });

  return {
    status: outcome.status,
    messageCount: bufferedMessages.length,
    reason: outcome.reason,
  };
}
