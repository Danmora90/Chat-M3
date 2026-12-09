import { supabaseAdmin } from './supabase.js';
import { logger } from '../middleware/logger.js';

const DEFAULT_BOOKING_URL =
    'https://calendar.google.com/calendar/u/0/appointments/schedules/AcZssZ1tDvz0a8OXV55JFwz0X0You210QVj2RED-KRhm8YuUiOzuaxwBt1ov7JNUf1AsrAdhRPaHa6UW';

/**
 * Lista blanca de configuraciones operativas que el Admin Copilot puede consultar y modificar
 * en caliente desde la tabla `system_settings` (con fallback a variables de entorno y defaults).
 */
export const ALLOWED_SYSTEM_SETTINGS = {
    booking_schedule_url: {
        label: 'Enlace oficial de agendamiento de citas',
        description: 'URL que el agente comercial envía al cliente cuando quiere agendar una reunión.',
        getDefault: () => (process.env.BOOKING_SCHEDULE_URL || '').trim() || DEFAULT_BOOKING_URL,
        validate: (val) => {
            const trimmed = String(val || '').trim();
            if (!/^https?:\/\/\S+$/i.test(trimmed)) {
                return 'Debe ser una URL válida que empiece por http:// o https://';
            }
            return null;
        }
    },
    human_handoff_notification_numbers: {
        label: 'Números de WhatsApp para alertas de asesor humano',
        description: 'Lista de números con código de país separados por coma (ej: +573045438229,+573114108754).',
        getDefault: () => (process.env.HUMAN_HANDOFF_NOTIFICATION_NUMBERS || '').trim() || '+573045438229',
        validate: (val) => {
            const parts = String(val || '').split(',').map(s => s.trim()).filter(Boolean);
            if (parts.length === 0) return 'Debes indicar al menos un número de teléfono válido.';
            const invalid = parts.find(p => !/^\+?\d{7,15}$/.test(p.replace(/[\s\-()]/g, '')));
            if (invalid) return `Número inválido: "${invalid}". Usa formato internacional como +573045438229.`;
            return null;
        }
    },
    human_handoff_template_sid: {
        label: 'Content SID del template de Twilio para traspaso a humano',
        description: 'Identificador HX... de la plantilla aprobada en Twilio/Meta para notificar solicitudes de asesor humano.',
        getDefault: () => (process.env.HUMAN_HANDOFF_TEMPLATE_SID || '').trim(),
        validate: (val) => {
            const trimmed = String(val || '').trim();
            if (trimmed && !/^HX[a-fA-F0-9]{32}$/.test(trimmed)) {
                return 'El Content SID debe tener formato HX seguido de 32 caracteres hexadecimales (o vacío para desactivar).';
            }
            return null;
        }
    }
};

const CACHE_TTL_MS = 60 * 1000;
const settingsCache = new Map(); // key -> { value, expiresAt }

/**
 * Obtiene el valor activo de una configuración operativa (Supabase -> caché 60s -> env/default).
 */
export async function getSystemSetting(key, forceRefresh = false) {
    const spec = ALLOWED_SYSTEM_SETTINGS[key];
    if (!spec) {
        throw new Error(`Configuración no permitida: ${key}`);
    }

    const now = Date.now();
    const cached = settingsCache.get(key);
    if (!forceRefresh && cached && now < cached.expiresAt) {
        return cached.value;
    }

    try {
        const { data, error } = await supabaseAdmin
            .from('system_settings')
            .select('value')
            .eq('key', key)
            .maybeSingle();

        if (error) {
            logger.warn(`systemConfigService: Error leyendo "${key}", usando fallback sin cachear fallo`, {
                error: error.message
            });
            return cached?.value ?? spec.getDefault();
        }

        const resolvedValue = (data?.value !== null && data?.value !== undefined && String(data.value).trim() !== '')
            ? String(data.value).trim()
            : spec.getDefault();

        settingsCache.set(key, {
            value: resolvedValue,
            expiresAt: Date.now() + CACHE_TTL_MS
        });

        return resolvedValue;
    } catch (err) {
        logger.error(`systemConfigService: Excepción leyendo "${key}"`, { error: err.message });
        return cached?.value ?? spec.getDefault();
    }
}

/**
 * Retorna todas las configuraciones operativas permitidas con su valor actual y metadatos.
 */
export async function getAllSystemSettings() {
    const keys = Object.keys(ALLOWED_SYSTEM_SETTINGS);
    const result = {};

    for (const key of keys) {
        const spec = ALLOWED_SYSTEM_SETTINGS[key];
        const value = await getSystemSetting(key, true);
        result[key] = {
            key,
            label: spec.label,
            description: spec.description,
            value
        };
    }

    return result;
}

/**
 * Actualiza una configuración operativa permitida en Supabase y refresca la caché en caliente.
 */
export async function setSystemSetting(key, value, updatedBy = 'admin_copilot') {
    const spec = ALLOWED_SYSTEM_SETTINGS[key];
    if (!spec) {
        throw new Error(`Configuración "${key}" no está permitida. Claves válidas: ${Object.keys(ALLOWED_SYSTEM_SETTINGS).join(', ')}`);
    }

    const validationError = spec.validate(value);
    if (validationError) {
        throw new Error(validationError);
    }

    const cleanValue = String(value ?? '').trim();
    const now = new Date().toISOString();

    const { error } = await supabaseAdmin
        .from('system_settings')
        .upsert({
            key,
            value: cleanValue,
            updated_at: now,
            updated_by: updatedBy
        });

    if (error) {
        logger.error(`systemConfigService: Error guardando "${key}"`, { error: error.message });
        throw error;
    }

    settingsCache.set(key, {
        value: cleanValue || spec.getDefault(),
        expiresAt: Date.now() + CACHE_TTL_MS
    });

    logger.info(`systemConfigService: Configuración "${key}" actualizada en caliente`, { updatedBy });

    return {
        key,
        label: spec.label,
        value: cleanValue || spec.getDefault(),
        updated_at: now,
        updated_by: updatedBy
    };
}
