import { defineTool as tool } from "./toolFactory.js";
import { z } from "zod";
import { supabaseAdmin } from "../services/supabase.js";
import { notifyHumanHandoffRequested } from "../services/humanHandoffNotificationService.js";
import { logger } from "../middleware/logger.js";

export const humanHandoffTool = tool(
    async ({ motivo }, config) => {
        try {
            const threadId = config?.configurable?.thread_id;
            const chatId =
                config?.configurable?.chatId ||
                (threadId ? threadId.replace(/^conversation_/, "").split("_")[0] : null);

            if (!chatId) {
                logger.warn("solicitar_agente_humano: No se pudo resolver chatId");
                return "Error: No se pudo identificar la conversación actual para activar el modo humano.";
            }

            // 1. Pausar la IA en la conversación (Modo Humano real en WhatsApp, Instagram y Facebook)
            const nowIso = new Date().toISOString();
            const { error: pauseError } = await supabaseAdmin
                .from("chats")
                .update({
                    is_ai_paused: true,
                    updated_at: nowIso
                })
                .eq("id", chatId);

            if (pauseError) {
                logger.error("solicitar_agente_humano: Error activando is_ai_paused en Supabase", {
                    chatId,
                    error: pauseError.message
                });
                return `Error al activar el modo humano: ${pauseError.message}`;
            }

            // 2. Obtener datos del cliente y canal para enriquecer la notificación de Twilio
            let nombreCliente = "Cliente sin nombre";
            let contactoCliente = "No especificado";
            let canal = "WhatsApp";

            try {
                const { data: chatData } = await supabaseAdmin
                    .from("chats")
                    .select("channel, users(display_name, phone_number)")
                    .eq("id", chatId)
                    .maybeSingle();

                if (chatData) {
                    if (chatData.channel) canal = chatData.channel;
                    const userObj = Array.isArray(chatData.users) ? chatData.users[0] : chatData.users;
                    if (userObj?.display_name) nombreCliente = userObj.display_name;
                    if (userObj?.phone_number) contactoCliente = userObj.phone_number;
                }
            } catch (lookupErr) {
                logger.warn("solicitar_agente_humano: No se pudieron consultar los datos del cliente", {
                    chatId,
                    error: lookupErr.message
                });
            }

            const cleanMotivo = (motivo || "").trim() || "El cliente solicitó hablar con un asesor humano.";

            // 3. Disparar notificación por template de Twilio en segundo plano (no bloquea la respuesta al cliente)
            notifyHumanHandoffRequested({
                nombreCliente,
                contactoCliente,
                canal,
                motivo: cleanMotivo
            }).catch((err) => {
                logger.error("solicitar_agente_humano: Fallo inesperado en notificación de traspaso", {
                    chatId,
                    error: err.message
                });
            });

            logger.info("solicitar_agente_humano: Modo humano activado y notificación disparada", {
                chatId,
                nombreCliente,
                canal,
                motivo: cleanMotivo
            });

            return (
                `✅ Conversación pasada a Modo Humano (IA pausada) y notificación enviada al equipo de asesores.\n` +
                `INSTRUCCIÓN PARA TU RESPUESTA:\n` +
                `- Confirma amablemente al cliente que ya transferiste su conversación a un asesor humano y que pronto se pondrá en contacto por este mismo medio.\n` +
                `- No sigas haciendo preguntas comerciales ni cotizando después de esta confirmación.`
            );
        } catch (error) {
            logger.error("solicitar_agente_humano: Excepción inesperada", { error: error.message });
            return `Error inesperado al transferir a un agente humano: ${error.message}`;
        }
    },
    {
        name: "solicitar_agente_humano",
        description:
            "Pausa la respuesta automática de la IA (activa Modo Humano) y envía una notificación al asesor humano por WhatsApp. Úsala inmediatamente cuando el cliente pida hablar con un asesor, agente o persona real.",
        schema: z.object({
            motivo: z
                .string()
                .optional()
                .describe("Resumen breve de por qué el cliente solicita atención humana (ej: 'Quiere hablar con un asesor sobre su cotización').")
        })
    }
);
