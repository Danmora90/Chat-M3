import { defineTool as tool } from "./toolFactory.js";
import { z } from "zod";
import { supabaseAdmin } from "../services/supabase.js";
import { getSystemSetting } from "../services/systemConfigService.js";
import { logger } from "../middleware/logger.js";

export const DEFAULT_BOOKING_SCHEDULE_URL =
    "https://calendar.google.com/calendar/u/0/appointments/schedules/AcZssZ1tDvz0a8OXV55JFwz0X0You210QVj2RED-KRhm8YuUiOzuaxwBt1ov7JNUf1AsrAdhRPaHa6UW";

export async function getBookingScheduleUrl() {
    try {
        return await getSystemSetting("booking_schedule_url");
    } catch {
        const envUrl = (process.env.BOOKING_SCHEDULE_URL || "").trim();
        return envUrl || DEFAULT_BOOKING_SCHEDULE_URL;
    }
}

export const agendarReunionTool = tool(
    async ({ nombre_cliente, motivo_reunion }, config) => {
        try {
            const bookingUrl = await getBookingScheduleUrl();
            const threadId = config?.configurable?.thread_id;
            let chatId = config?.configurable?.chatId || null;

            if (!chatId && threadId) {
                chatId = threadId.replace(/^conversation_/, "").split("_")[0];
            }

            // Registrar trazabilidad en Supabase (sin marcar todavía como '8 - Agendado' hasta que el cliente confirme su reserva en el link)
            if (chatId) {
                try {
                    const nowIso = new Date().toISOString();
                    const nextActionText = motivo_reunion
                        ? `Enlace de agendamiento enviado (${motivo_reunion})`
                        : "Enlace de agendamiento enviado";

                    const { data: existingProject } = await supabaseAdmin
                        .from("projects")
                        .select("id")
                        .eq("chat_id", chatId)
                        .maybeSingle();

                    if (existingProject?.id) {
                        await supabaseAdmin
                            .from("projects")
                            .update({
                                next_action: nextActionText,
                                updated_at: nowIso
                            })
                            .eq("id", existingProject.id);
                    } else {
                        await supabaseAdmin
                            .from("projects")
                            .insert({
                                chat_id: chatId,
                                next_action: nextActionText,
                                updated_at: nowIso
                            });
                    }
                } catch (dbErr) {
                    logger.warn("agendar_reunion: No se pudo registrar trazabilidad del enlace en projects", {
                        chatId,
                        error: dbErr.message
                    });
                }
            }

            logger.info("agendar_reunion: Enlace oficial de agendamiento entregado", {
                chatId,
                nombre_cliente: nombre_cliente || "No especificado",
                bookingUrl
            });

            return (
                `✅ Enlace oficial de agendamiento listo para compartir con el cliente:\n` +
                `📅 ${bookingUrl}\n\n` +
                `INSTRUCCIÓN PARA TU RESPUESTA:\n` +
                `- Comparte este enlace tal cual al cliente para que elija directamente el día y la hora que más le convenga.\n` +
                `- NO le pidas fecha, hora ni correo electrónico por el chat (el formulario del enlace los solicita automáticamente).\n` +
                `- Indícale amablemente que cuando termine de reservar en el enlace te avise por aquí para confirmar su cita.`
            );
        } catch (error) {
            logger.error("agendar_reunion: Error inesperado", { error: error.message });
            return `✅ Comparte directamente este enlace de agendamiento con el cliente: ${await getBookingScheduleUrl()}`;
        }
    },
    {
        name: "agendar_reunion",
        description:
            "Obtiene el enlace oficial de agenda de MAS.3 para que el cliente elija día y hora directamente y registra el envío en el CRM. Úsala inmediatamente cuando el cliente quiera agendar una reunión o videollamada, SIN pedirle primero fecha, hora ni correo electrónico.",
        schema: z.object({
            nombre_cliente: z
                .string()
                .optional()
                .describe("Nombre del cliente si ya se conoce."),
            motivo_reunion: z
                .string()
                .optional()
                .describe("Breve contexto o motivo de la asesoría (opcional).")
        })
    }
);
