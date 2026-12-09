import { supabaseAdmin } from './supabase.js';
import { systemPrompt as defaultPrompt } from '../prompts/system.js';
import { logger } from '../middleware/logger.js';

let cachedPrompt = null;
let isCustom = false;
let lastUpdated = null;
let lastUpdatedBy = null;
let cacheExpiresAt = 0;

const PROMPT_SETTING_KEY = 'agent_system_prompt';
const parsedTtl = Number.parseInt(process.env.PROMPT_CACHE_TTL_MS || '60000', 10);
const PROMPT_CACHE_TTL_MS = Number.isFinite(parsedTtl) && parsedTtl >= 0 ? parsedTtl : 60000;

/**
 * Obtiene el prompt activo del sistema.
 * Usa caché en memoria con TTL (por defecto 60s) para evitar lecturas repetitivas
 * y permitir sincronización entre múltiples réplicas o cambios directos en Supabase.
 * Si Supabase falla temporalmente, no envenena la caché y reintenta en la próxima llamada.
 */
export async function getSystemPrompt(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && cachedPrompt && now < cacheExpiresAt) {
        return cachedPrompt;
    }

    try {
        const { data, error } = await supabaseAdmin
            .from('system_settings')
            .select('value, updated_at, updated_by')
            .eq('key', PROMPT_SETTING_KEY)
            .maybeSingle();

        if (error) {
            logger.warn('promptService: Could not read from system_settings, using fallback without caching failure', { error: error.message });
            return cachedPrompt || defaultPrompt;
        }

        if (data && data.value && data.value.trim().length > 0) {
            cachedPrompt = data.value;
            isCustom = true;
            lastUpdated = data.updated_at;
            lastUpdatedBy = data.updated_by;
            cacheExpiresAt = Date.now() + PROMPT_CACHE_TTL_MS;
            logger.info('promptService: Custom prompt loaded successfully from Supabase');
            return cachedPrompt;
        }

        // Consulta exitosa sin prompt personalizado en BD -> usar versión de fábrica con TTL normal
        cachedPrompt = defaultPrompt;
        isCustom = false;
        lastUpdated = null;
        lastUpdatedBy = null;
        cacheExpiresAt = Date.now() + PROMPT_CACHE_TTL_MS;
        return defaultPrompt;
    } catch (err) {
        logger.error('promptService: Exception reading system prompt, falling back without caching failure', err);
        return cachedPrompt || defaultPrompt;
    }
}

/**
 * Retorna los detalles del prompt actual para la vista del Administrador en el CRM.
 * Siempre refresca desde Supabase para reflejar el estado real de BD.
 */
export async function getPromptDetails() {
    const activePrompt = await getSystemPrompt(true);

    return {
        prompt: activePrompt,
        is_custom: isCustom,
        default_prompt: defaultPrompt,
        updated_at: lastUpdated,
        updated_by: lastUpdatedBy
    };
}

/**
 * Guarda un nuevo prompt en Supabase y actualiza la caché en memoria en caliente
 */
export async function saveSystemPrompt(newPrompt, userEmail = 'admin') {
    if (!newPrompt || typeof newPrompt !== 'string' || newPrompt.trim().length === 0) {
        throw new Error('El prompt no puede estar vacío');
    }

    const trimmedPrompt = newPrompt.trim();
    const now = new Date().toISOString();

    const { error } = await supabaseAdmin
        .from('system_settings')
        .upsert({
            key: PROMPT_SETTING_KEY,
            value: trimmedPrompt,
            updated_at: now,
            updated_by: userEmail
        });

    if (error) {
        logger.error('promptService: Error saving prompt to Supabase', error);
        throw error;
    }

    // Registrar también en el historial de versiones (prompt_history)
    try {
        const { error: histError } = await supabaseAdmin
            .from('prompt_history')
            .insert({
                prompt: trimmedPrompt,
                created_at: now,
                created_by: userEmail
            });
        if (histError) {
            logger.warn('promptService: Could not write to prompt_history', { error: histError.message });
        }
    } catch (histErr) {
        logger.warn('promptService: Exception writing to prompt_history', histErr);
    }

    // Actualizar en caliente la memoria del servidor y renovar TTL
    cachedPrompt = trimmedPrompt;
    isCustom = true;
    lastUpdated = now;
    lastUpdatedBy = userEmail;
    cacheExpiresAt = Date.now() + PROMPT_CACHE_TTL_MS;

    logger.info('promptService: System prompt updated in Supabase and cached in memory', { updatedBy: userEmail });

    return {
        prompt: cachedPrompt,
        is_custom: true,
        default_prompt: defaultPrompt,
        updated_at: lastUpdated,
        updated_by: lastUpdatedBy
    };
}

/**
 * Restablece el prompt a la versión de fábrica (system.js)
 */
export async function resetSystemPrompt(userEmail = 'admin') {
    logger.info('promptService: Resetting system prompt to default (system.js)');

    const { error: deleteError } = await supabaseAdmin
        .from('system_settings')
        .delete()
        .eq('key', PROMPT_SETTING_KEY);

    if (deleteError) {
        logger.error('promptService: Error deleting custom prompt from Supabase', deleteError);
        throw deleteError;
    }

    // Registrar en el historial que se restableció a valores de fábrica
    try {
        const { error: histError } = await supabaseAdmin
            .from('prompt_history')
            .insert({
                prompt: defaultPrompt,
                created_at: new Date().toISOString(),
                created_by: `${userEmail} (Fábrica)`
            });
        if (histError) {
            logger.warn('promptService: Could not write reset to prompt_history', { error: histError.message });
        }
    } catch (histErr) {
        logger.warn('promptService: Exception writing reset to prompt_history', histErr);
    }

    cachedPrompt = defaultPrompt;
    isCustom = false;
    lastUpdated = null;
    lastUpdatedBy = null;
    cacheExpiresAt = Date.now() + PROMPT_CACHE_TTL_MS;

    return {
        prompt: defaultPrompt,
        is_custom: false,
        default_prompt: defaultPrompt,
        updated_at: null,
        updated_by: null
    };
}

/**
 * Retorna las últimas versiones registradas en el historial (por defecto las últimas 5)
 */
export async function getPromptHistory(limit = 5) {
    try {
        const { data, error } = await supabaseAdmin
            .from('prompt_history')
            .select('id, prompt, created_at, created_by')
            .order('created_at', { ascending: false })
            .limit(limit);

        if (error) {
            logger.warn('promptService: Could not fetch prompt history', { error: error.message });
            return [];
        }

        return data || [];
    } catch (err) {
        logger.error('promptService: Exception fetching prompt history', err);
        return [];
    }
}

