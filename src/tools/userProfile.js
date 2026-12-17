import { defineTool as tool } from "./toolFactory.js";
import { z } from "zod";
import { supabaseAdmin, updateUser } from "../services/supabase.js";
import { logger } from "../middleware/logger.js";

const INVALID_GENERIC_NAMES = new Set([
    'cliente',
    'usuario',
    'desconocido',
    'anonimo',
    'anónimo',
    'sin nombre',
    'n/a',
    'na',
    'none',
    'null',
    'felipe',
    'mas3',
    'mas.3',
    'instagram user',
    'facebook user'
]);

/**
 * Limpia y valida el nombre del cliente antes de persistirlo
 */
export function sanitizeClientName(rawName) {
    if (!rawName || typeof rawName !== 'string') return null;
    const cleaned = rawName
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '')
        .trim();

    if (cleaned.length < 2 || cleaned.length > 60) return null;
    if (/^\+?\d[\d\s\-()]{4,}$/.test(cleaned)) return null;
    if (INVALID_GENERIC_NAMES.has(cleaned.toLowerCase())) return null;

    return cleaned;
}

export const updateUserDisplayNameTool = tool(
    async ({ name }, config) => {
        try {
            const cleanName = sanitizeClientName(name);
            if (!cleanName) {
                logger.warn('update_user_display_name rejected invalid name', { rawName: name });
                return "Error: El nombre proporcionado no parece un nombre de persona válido.";
            }

            // 1. Resolver user_id directamente desde configurable o vía chatId/thread_id
            let userId = config?.configurable?.userId || null;
            let chatId = config?.configurable?.chatId || null;

            if (!chatId) {
                const threadId = config?.configurable?.thread_id;
                if (threadId) {
                    // Soporta tanto conversation_{chatId} (WhatsApp/DM) como conversation_{chatId}_{postScope} (comentarios Meta)
                    chatId = threadId.replace(/^conversation_/, '').split('_')[0];
                }
            }

            if (!userId) {
                if (!chatId) {
                    logger.warn('update_user_display_name: missing userId and chatId/thread_id in config');
                    return "Error: No se pudo identificar la conversación.";
                }

                const { data: chat, error: chatError } = await supabaseAdmin
                    .from('chats')
                    .select('user_id')
                    .eq('id', chatId)
                    .single();

                if (chatError || !chat?.user_id) {
                    logger.error('update_user_display_name: chat not found', { chatId, error: chatError?.message });
                    return "Error: No se pudo encontrar el chat asociado.";
                }

                userId = chat.user_id;
            }

            // 2. Preservar metadata existente y marcar nombre como confirmado por el cliente
            const { data: existingUser } = await supabaseAdmin
                .from('users')
                .select('metadata')
                .eq('id', userId)
                .maybeSingle();

            const mergedMetadata = {
                ...(existingUser?.metadata || {}),
                name_source: 'client_confirmed',
                name_updated_by: 'agent_tool',
                name_updated_at: new Date().toISOString()
            };

            // 3. Actualizar el usuario en Supabase
            const updatedUser = await updateUser(userId, {
                display_name: cleanName,
                metadata: mergedMetadata,
                updated_at: new Date().toISOString()
            });

            logger.info('update_user_display_name: client display_name updated', {
                userId,
                chatId,
                displayName: updatedUser.display_name
            });

            return `Nombre actualizado correctamente a: ${updatedUser.display_name}. Puedes continuar la conversación llamando al usuario por su nombre.`;
        } catch (error) {
            logger.error('Error updating user name via update_user_display_name tool:', {
                error: error.message,
                stack: error.stack
            });
            return "Hubo un error al actualizar el nombre.";
        }
    },
    {
        name: "update_user_display_name",
        description: "OBLIGATORIO: Guarda o actualiza el nombre real del cliente en el CRM y en la lista de conversaciones. Llámala INMEDIATAMENTE cada vez que el cliente indique su nombre o apellido (aunque venga mezclado con ciudad u otros datos, pasa solo el nombre de la persona).",
        schema: z.object({
            name: z.string().describe("Solo el nombre o nombre completo de la persona (sin ciudad ni texto adicional, ej: 'Natalia Tellez')")
        })
    }
);
