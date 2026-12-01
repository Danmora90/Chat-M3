import OpenAI from 'openai';
import { supabaseAdmin, updateUser } from './supabase.js';
import { sanitizeClientName } from '../tools/userProfile.js';
import { logger } from '../middleware/logger.js';

let openaiClient = null;
// Mutex ligero en memoria para evitar ejecuciones simultáneas sobre el mismo usuario
const inFlightUsers = new Set();

function getOpenAIClient() {
    if (!openaiClient) {
        openaiClient = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    }
    return openaiClient;
}

/**
 * Determina si el usuario ya cuenta con un nombre real asignado
 */
function hasValidAssignedName(userRow) {
    if (!userRow) return true;
    const displayName = (userRow.display_name || '').trim();
    if (!displayName) return false;

    // Si ya fue confirmado explícitamente por la tool o por el extractor, no volver a ejecutar
    if (userRow.metadata?.name_source === 'client_confirmed') {
        return true;
    }

    // Si es igual al número telefónico o a placeholders de Meta, sigue pendiente
    if (userRow.phone_number && displayName === userRow.phone_number) return false;
    if (/^\+?\d[\d\s\-()]{5,}$/.test(displayName)) return false;
    if (/^(INSTAGRAM|FACEBOOK)\s+User$/i.test(displayName)) return false;
    if (/^(cliente|usuario|desconocido)/i.test(displayName)) return false;

    // Para usuarios históricos previos a este cambio que ya tenían un nombre real guardado
    return displayName.length >= 2;
}

/**
 * Formatea un nombre a Title Case respetando conectores comunes en español
 */
function toTitleCaseName(name) {
    const lowerConnectors = new Set(['de', 'del', 'la', 'las', 'los', 'y']);
    return name
        .split(' ')
        .filter(Boolean)
        .map((word, idx) => {
            const lower = word.toLowerCase();
            if (idx > 0 && lowerConnectors.has(lower)) return lower;
            return lower.charAt(0).toUpperCase() + lower.slice(1);
        })
        .join(' ');
}

/**
 * Red de seguridad (B1): si tras un mensaje del cliente el usuario aún no tiene nombre
 * confirmado en `public.users`, usa un extractor ligero en modo JSON para detectar si el
 * cliente proporcionó su nombre y persistirlo automáticamente en Supabase.
 *
 * No lanza excepciones hacia el llamador para nunca interrumpir el flujo de mensajería.
 *
 * @param {Object} params
 * @param {string} params.chatId - ID del chat
 * @param {string} params.userId - ID del usuario en Supabase
 * @param {string} [params.latestUserMessage] - Último mensaje enviado por el cliente
 * @returns {Promise<{ updated: boolean, name?: string, reason?: string }>}
 */
export async function extractAndSaveClientNameIfMissing({ chatId, userId, latestUserMessage = '' }) {
    if (!chatId || !userId) {
        return { updated: false, reason: 'missing_ids' };
    }

    if (!process.env.OPENAI_API_KEY) {
        return { updated: false, reason: 'missing_openai_key' };
    }

    if (inFlightUsers.has(userId)) {
        return { updated: false, reason: 'in_flight' };
    }

    inFlightUsers.add(userId);

    try {
        // 1. Verificar en BD si el usuario ya tiene nombre confirmado (ej. ya lo guardó la tool)
        const { data: userRow, error: userErr } = await supabaseAdmin
            .from('users')
            .select('id, display_name, phone_number, metadata')
            .eq('id', userId)
            .maybeSingle();

        if (userErr || !userRow) {
            return { updated: false, reason: 'user_not_found' };
        }

        if (hasValidAssignedName(userRow)) {
            return { updated: false, reason: 'already_has_name' };
        }

        // 2. Cargar últimos 5 mensajes del chat para tener contexto (ej. pregunta del bot + respuesta del cliente)
        const { data: recentMessages, error: msgErr } = await supabaseAdmin
            .from('messages')
            .select('role, content, created_at')
            .eq('chat_id', chatId)
            .in('role', ['user', 'assistant'])
            .order('created_at', { ascending: false })
            .limit(5);

        if (msgErr) {
            logger.warn('nameExtractor: Could not fetch recent messages', { chatId, error: msgErr.message });
            return { updated: false, reason: 'messages_fetch_error' };
        }

        const chronological = (recentMessages || []).reverse();
        const transcriptLines = chronological
            .map(m => `${m.role === 'user' ? 'CLIENTE' : 'ASESOR'}: ${String(m.content || '').slice(0, 300)}`)
            .filter(Boolean);

        // Asegurar que el último mensaje recibido esté presente si aún no se había reflejado
        const cleanLatest = String(latestUserMessage || '').trim();
        if (cleanLatest && !chronological.some(m => m.role === 'user' && (m.content || '').includes(cleanLatest.slice(0, 60)))) {
            transcriptLines.push(`CLIENTE: ${cleanLatest.slice(0, 300)}`);
        }

        // Solo analizar si hay al menos un mensaje de texto real del cliente
        const hasClientText = transcriptLines.some(line => {
            if (!line.startsWith('CLIENTE:')) return false;
            const body = line.replace('CLIENTE:', '').trim();
            return body.length >= 2 && !/^\[(Foto|Imagen|Video|Sticker|Archivo|Nota de voz|Mensaje vacío)\]$/i.test(body);
        });

        if (!hasClientText) {
            return { updated: false, reason: 'no_client_text' };
        }

        // 3. Ejecutar extractor ligero en modo JSON estricto
        const openai = getOpenAIClient();
        const model = process.env.NAME_EXTRACTOR_MODEL || process.env.OPENAI_MODEL || 'gpt-4o-mini';

        const completion = await openai.chat.completions.create({
            model,
            temperature: 0,
            max_tokens: 80,
            response_format: { type: 'json_object' },
            messages: [
                {
                    role: 'system',
                    content: `Eres un extractor estricto de nombres propios de clientes en conversaciones de WhatsApp/Instagram.
Analiza los últimos mensajes y determina si el CLIENTE indicó explícitamente su propio nombre (nombre de pila o nombre completo).

REGLAS ESTRICTAS:
1. Extrae ÚNICAMENTE el nombre propio de la persona que escribe (ej: de "Natalia Tellez en Bogotá" -> "Natalia Tellez"; de "Hola soy Carlos" -> "Carlos").
2. NUNCA extraigas ciudades (Bogotá, Medellín, Chía, etc.), barrios, nombres de conjuntos/proyectos residenciales, medidas, precios ni saludos.
3. NUNCA extraigas el nombre del asesor ("Felipe") ni el nombre de la empresa ("Mas3" / "MAS.3").
4. Si el cliente NO ha dicho su nombre, devuelve {"found": false, "name": null}.
5. Responde EXCLUSIVAMENTE JSON válido: {"found": boolean, "name": string | null}.`
                },
                {
                    role: 'user',
                    content: `Conversación reciente:\n${transcriptLines.join('\n')}`
                }
            ]
        });

        const rawJson = completion.choices?.[0]?.message?.content;
        if (!rawJson) {
            return { updated: false, reason: 'empty_llm_response' };
        }

        let parsed;
        try {
            parsed = JSON.parse(rawJson);
        } catch {
            return { updated: false, reason: 'invalid_json' };
        }

        if (!parsed?.found || !parsed?.name) {
            return { updated: false, reason: 'not_found' };
        }

        const sanitized = sanitizeClientName(parsed.name);
        if (!sanitized) {
            return { updated: false, reason: 'rejected_by_sanitizer' };
        }

        const formattedName = toTitleCaseName(sanitized);

        // 4. Persistir nombre en Supabase preservando metadata existente
        const mergedMetadata = {
            ...(userRow.metadata || {}),
            name_source: 'client_confirmed',
            name_updated_by: 'auto_extractor',
            name_updated_at: new Date().toISOString()
        };

        await updateUser(userId, {
            display_name: formattedName,
            metadata: mergedMetadata,
            updated_at: new Date().toISOString()
        });

        logger.info('nameExtractor: Auto-extracted and saved client display_name', {
            chatId,
            userId,
            displayName: formattedName
        });

        return { updated: true, name: formattedName };
    } catch (error) {
        logger.error('nameExtractor: Error extracting client name', {
            chatId,
            userId,
            error: error.message
        });
        return { updated: false, reason: 'exception' };
    } finally {
        inFlightUsers.delete(userId);
    }
}
