import { sendWhatsAppTemplate } from './twilio.js';
import { getSystemSetting } from './systemConfigService.js';
import { logger } from '../middleware/logger.js';

// Destinatario por defecto cuando un cliente solicita hablar con un agente humano
const DEFAULT_HANDOFF_RECIPIENTS = [
    '+573045438229'
];

/**
 * Normaliza el nombre del canal para mostrarlo legible en la notificación
 */
function formatChannelName(channel) {
    const raw = String(channel || '').trim().toLowerCase();
    if (raw === 'instagram') return 'Instagram';
    if (raw === 'facebook' || raw === 'messenger') return 'Facebook';
    if (raw === 'whatsapp') return 'WhatsApp';
    return channel ? String(channel) : 'WhatsApp';
}

/**
 * Envía una notificación por plantilla de Twilio al equipo humano cuando un cliente pide hablar con un asesor.
 *
 * Variables esperadas en la plantilla de Twilio (HUMAN_HANDOFF_TEMPLATE_SID):
 *   {{1}} -> Nombre del cliente
 *   {{2}} -> Teléfono o contacto del cliente
 *   {{3}} -> Canal (WhatsApp, Instagram, Facebook)
 *   {{4}} -> Motivo o resumen de la solicitud
 *
 * Si HUMAN_HANDOFF_TEMPLATE_SID aún no está configurado en el entorno, registra un aviso
 * y omite el envío sin lanzar error para no interrumpir el traspaso a modo humano.
 */
export async function notifyHumanHandoffRequested({
    nombreCliente,
    contactoCliente,
    canal = 'WhatsApp',
    motivo = 'El cliente solicitó hablar con un asesor humano.'
}) {
    try {
        const templateSid = (await getSystemSetting('human_handoff_template_sid')).trim();
        const rawRecipients = await getSystemSetting('human_handoff_notification_numbers');
        const recipients = rawRecipients
            ? rawRecipients.split(',').map(n => n.trim()).filter(Boolean)
            : DEFAULT_HANDOFF_RECIPIENTS;

        const contentVariables = {
            "1": String(nombreCliente || 'Cliente sin nombre').trim(),
            "2": String(contactoCliente || 'No especificado').trim(),
            "3": formatChannelName(canal),
            "4": String(motivo || 'Solicita hablar con un asesor humano').trim()
        };

        if (!templateSid) {
            logger.warn('HumanHandoffNotification: HUMAN_HANDOFF_TEMPLATE_SID no está configurado aún. Notificación omitida.', {
                recipients,
                contentVariables
            });
            return {
                success: false,
                skipped: true,
                reason: 'MISSING_TEMPLATE_SID'
            };
        }

        logger.info('HumanHandoffNotification: Enviando notificación de traspaso a agente humano', {
            templateSid,
            recipients,
            contentVariables
        });

        const results = await Promise.allSettled(
            recipients.map(async (phone) => {
                const res = await sendWhatsAppTemplate(phone, templateSid, contentVariables);
                return { phone, sid: res.sid, status: res.status };
            })
        );

        let sentCount = 0;
        let errorCount = 0;

        results.forEach((res, index) => {
            const phone = recipients[index];
            if (res.status === 'fulfilled') {
                sentCount++;
                logger.info(`HumanHandoffNotification: Notificación enviada a ${phone}`, { sid: res.value.sid });
            } else {
                errorCount++;
                logger.error(`HumanHandoffNotification: Error enviando notificación a ${phone}`, {
                    error: res.reason?.message || res.reason
                });
            }
        });

        return { success: errorCount === 0, sentCount, errorCount };
    } catch (error) {
        logger.error('HumanHandoffNotification: Error inesperado enviando notificación', {
            error: error.message
        });
        return { success: false, error: error.message };
    }
}
