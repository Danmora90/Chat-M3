import { getAgent } from '../agent/graph.js';
import { supabaseAdmin, saveMessage } from './supabase.js';
import { sendWhatsAppMessage } from './twilio.js';
import { generateThreadId } from '../utils/session.js';
import { extractAndSaveClientNameIfMissing } from './nameExtractorService.js';
import { logger } from '../middleware/logger.js';

// Rango configurable en segundos (por defecto entre 60s y 300s = 1 a 5 minutos)
const MIN_DELAY_SECONDS = parseInt(process.env.MIN_RESPONSE_DELAY_SEC || '60', 10);
const MAX_DELAY_SECONDS = parseInt(process.env.MAX_RESPONSE_DELAY_SEC || '300', 10);

/**
 * Mapa de respuestas pendientes en memoria: chatId -> Objeto de tarea
 * {
 *   timeoutId,
 *   scheduledAt: timestamp,
 *   fireAt: timestamp,
 *   messages: [string],
 *   userPhone: string,
 *   userId: string
 * }
 */
const pendingResponses = new Map();

/**
 * Calcula un tiempo de espera aleatorio en milisegundos entre MIN y MAX
 */
function calculateRandomDelayMs() {
    const min = Math.max(1, MIN_DELAY_SECONDS);
    const max = Math.max(min, MAX_DELAY_SECONDS);
    const seconds = Math.floor(Math.random() * (max - min + 1)) + min;
    return seconds * 1000;
}

function scheduleInMemory({ chatId, userPhone, userId, messageContent, delayMs }) {
    if (pendingResponses.has(chatId)) {
        const currentTask = pendingResponses.get(chatId);
        currentTask.messages.push(messageContent);
        const remainingSeconds = Math.max(0, Math.round((currentTask.fireAt - Date.now()) / 1000));

        logger.info('DelayedResponse: Buffered additional message from user during wait interval', {
            chatId,
            totalBuffered: currentTask.messages.length,
            remainingSeconds
        });
        return;
    }

    const resolvedDelayMs = delayMs ?? calculateRandomDelayMs();
    const delaySeconds = Math.round(resolvedDelayMs / 1000);
    const now = Date.now();

    logger.info('DelayedResponse: Scheduled humanized response interval', {
        chatId,
        userPhone,
        delaySeconds,
        delayMinutes: (delaySeconds / 60).toFixed(1)
    });

    const timeoutId = setTimeout(async () => {
        await delayedResponseService.executeDelayedResponse(chatId);
    }, resolvedDelayMs);

    pendingResponses.set(chatId, {
        timeoutId,
        scheduledAt: now,
        fireAt: now + resolvedDelayMs,
        messages: [messageContent],
        userPhone,
        userId
    });
}

export const delayedResponseService = {
    /**
     * Programa o acumula la respuesta de la IA con un intervalo aleatorio humano
     * @param {Object} params
     * @param {string} params.chatId - ID del chat
     * @param {string} params.userPhone - Teléfono del cliente
     * @param {string} params.userId - ID del usuario en Supabase
     * @param {string} params.messageContent - Contenido del mensaje recibido
     * @param {string} [params.channel='whatsapp'] - Canal de mensajería
     */
    scheduleResponse({ chatId, userPhone, userId, messageContent, channel = 'whatsapp' }) {
        if (!chatId || !messageContent) return;

        const delayMs = calculateRandomDelayMs();

        if (process.env.USE_TEMPORAL_WORKFLOWS === 'true') {
            import('../../dist-engine/temporal/client.js')
                .then(({ enqueueDebouncedChatMessage }) =>
                    enqueueDebouncedChatMessage({
                        chatId,
                        userPhone,
                        userId,
                        channel,
                        messageContent,
                        delayMs
                    })
                )
                .then(({ workflowId }) => {
                    logger.info('DelayedResponse (Temporal): Enqueued debounced message', {
                        chatId,
                        workflowId,
                        delaySeconds: Math.round(delayMs / 1000)
                    });
                })
                .catch((err) => {
                    logger.error('DelayedResponse (Temporal): Failed to enqueue, falling back to in-memory timer', {
                        chatId,
                        error: err.message
                    });
                    scheduleInMemory({ chatId, userPhone, userId, messageContent, delayMs });
                });
            return;
        }

        scheduleInMemory({ chatId, userPhone, userId, messageContent, delayMs });
    },

    /**
     * Ejecuta el turno del agente tras cumplirse el intervalo de tiempo aleatorio
     * @param {string} chatId
     */
    async executeDelayedResponse(chatId) {
        const task = pendingResponses.get(chatId);
        if (!task) return;

        // Limpiar del mapa antes de procesar
        pendingResponses.delete(chatId);

        try {
            // 1. Verificar si la IA fue pausada durante el tiempo de espera (intervención humana)
            const { data: chat, error: chatErr } = await supabaseAdmin
                .from('chats')
                .select('id, is_ai_paused')
                .eq('id', chatId)
                .maybeSingle();

            if (chatErr || !chat) {
                logger.warn('DelayedResponse: Chat not found on timer execution', { chatId });
                return;
            }

            if (chat.is_ai_paused) {
                logger.info('DelayedResponse: Cancelled response because AI was paused (human handoff active)', { chatId });
                extractAndSaveClientNameIfMissing({
                    chatId,
                    userId: task.userId,
                    latestUserMessage: task.messages.join('\n')
                }).catch(() => {});
                return;
            }

            // 2. Verificar si un asesor humano envió un mensaje manual durante la espera
            const { data: recentHumanMsg } = await supabaseAdmin
                .from('messages')
                .select('id, created_at, metadata')
                .eq('chat_id', chatId)
                .eq('role', 'assistant')
                .gt('created_at', new Date(task.scheduledAt).toISOString())
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle();

            if (recentHumanMsg && (recentHumanMsg.metadata?.manual || recentHumanMsg.metadata?.is_human)) {
                logger.info('DelayedResponse: Cancelled response because human advisor replied manually during wait interval', {
                    chatId,
                    recentMessageId: recentHumanMsg.id
                });
                extractAndSaveClientNameIfMissing({
                    chatId,
                    userId: task.userId,
                    latestUserMessage: task.messages.join('\n')
                }).catch(() => {});
                return;
            }

            // 3. Agrupar todos los mensajes que el cliente envió durante la espera
            const combinedMessage = task.messages.join('\n');

            logger.info('DelayedResponse: Invoking agent with aggregated thoughts', {
                chatId,
                messagesCount: task.messages.length,
                combinedPreview: combinedMessage.slice(0, 100)
            });

            // 4. Invocar al agente (Mastra si USE_MASTRA_AGENT=true, LangGraph por defecto)
            let responseText = '';
            const useMastra = process.env.USE_MASTRA_AGENT === 'true';

            if (useMastra) {
                const { runFelipeTurn } = await import('../../dist-engine/mastra/index.js');
                const mastraResult = await runFelipeTurn({
                    chatId,
                    userId: task.userId,
                    userPhone: task.userPhone,
                    messageContent: combinedMessage,
                    channel: 'whatsapp'
                });
                responseText = mastraResult.reply || '';
            } else {
                const agent = await getAgent();
                const threadId = generateThreadId(chatId);
                const config = {
                    configurable: {
                        thread_id: threadId,
                        chatId,
                        userId: task.userId
                    }
                };

                const result = await agent.invoke(
                    {
                        messages: [{ role: 'user', content: combinedMessage }],
                        userPhone: task.userPhone,
                        chatId,
                        userId: task.userId
                    },
                    config
                );
                const lastMessage = result.messages[result.messages.length - 1];
                responseText = lastMessage?.content || '';
            }

            // Red de seguridad B1 (asíncrona, sin bloquear): si el agente no ejecutó update_user_display_name,
            // intenta extraer y guardar el nombre automáticamente solo si el usuario aún no tiene nombre confirmado.
            extractAndSaveClientNameIfMissing({
                chatId,
                userId: task.userId,
                latestUserMessage: combinedMessage
            }).catch(() => {});

            if (!responseText) {
                logger.warn('DelayedResponse: Empty response generated by agent', { chatId });
                return;
            }

            const twilioResponse = await sendWhatsAppMessage(task.userPhone, responseText);

            logger.info('DelayedResponse: Human-like delayed response successfully delivered to WhatsApp', {
                chatId,
                to: task.userPhone,
                twilioSid: twilioResponse.sid
            });

            // 6. Guardar en base de datos con metadata de retardo
            await saveMessage(
                chatId,
                task.userId,
                'assistant',
                responseText,
                {
                    delayed_response: true,
                    aggregated_messages_count: task.messages.length
                },
                twilioResponse.sid
            );

        } catch (error) {
            logger.error('DelayedResponse: Error processing delayed response', {
                chatId,
                error: error.message,
                stack: error.stack
            });
        }
    },

    /**
     * Cancela cualquier respuesta programada para un chat (usado cuando un asesor humano interviene)
     * @param {string} chatId
     */
    cancelPendingResponse(chatId) {
        if (!chatId) return;
        if (pendingResponses.has(chatId)) {
            const task = pendingResponses.get(chatId);
            clearTimeout(task.timeoutId);
            pendingResponses.delete(chatId);
            logger.info('DelayedResponse: Cancelled pending response timer', { chatId });
        }
        if (process.env.USE_TEMPORAL_WORKFLOWS === 'true') {
            import('../../dist-engine/temporal/client.js')
                .then(({ signalHumanPaused }) => signalHumanPaused(chatId, 'human_handoff'))
                .then((signalled) => {
                    if (signalled) {
                        logger.info('DelayedResponse (Temporal): Signalled humanPaused to debounce workflow', { chatId });
                    }
                })
                .catch((err) => {
                    logger.warn('DelayedResponse (Temporal): Could not signal humanPaused', {
                        chatId,
                        error: err.message
                    });
                });
        }
    },

    /**
     * Verifica si hay una respuesta programada pendiente para un chat
     * @param {string} chatId
     * @returns {boolean}
     */
    hasPendingResponse(chatId) {
        return pendingResponses.has(chatId);
    }
};
