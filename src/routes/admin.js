import express from 'express';
import { supabaseAdmin } from '../services/supabase.js';
import { authMiddleware, requireRole } from '../middleware/authMiddleware.js';
import { getPromptDetails, saveSystemPrompt, resetSystemPrompt, getPromptHistory } from '../services/promptService.js';
import { analyzePromptToolGaps } from '../services/promptGapService.js';
import { scanResidentialProjects, getScoutedProjectsHistory, deleteScoutedProject, searchLocalScoutedProjects, clearAllScoutedProjects, getProjectLeads } from '../services/prospectingService.js';
import { logger } from '../middleware/logger.js';
import { catchAsync } from '../utils/errors.js';

const router = express.Router();

// Todas las rutas de administración requieren autenticación y rol ADMIN
router.use(authMiddleware);
router.use(requireRole('ADMIN'));

/**
 * GET /api/admin/users
 * Lista todos los operadores y miembros del equipo desde public.profiles
 */
router.get('/users', catchAsync(async (req, res) => {
    logger.info('Admin: List users requested', { adminId: req.user.id, adminEmail: req.user.email });

    // Asegurar que el administrador principal exista en la tabla profiles
    if (req.user.email === 'danielmoyemanizales@gmail.com') {
        await supabaseAdmin.from('profiles').upsert({
            id: req.user.id,
            email: req.user.email,
            full_name: req.user.full_name || 'Daniel Mora',
            role: 'ADMIN',
            updated_at: new Date().toISOString()
        });
    }

    const { data: profiles, error } = await supabaseAdmin
        .from('profiles')
        .select('id, email, full_name, role, avatar_url, created_at, updated_at')
        .order('created_at', { ascending: false });

    if (error) {
        logger.error('Admin: Error fetching profiles', error);
        throw error;
    }

    // Normalizar formato para el frontend
    const users = (profiles || []).map(p => ({
        id: p.id,
        email: p.email,
        full_name: p.full_name || 'Sin Nombre',
        role: (p.role || 'USER').toUpperCase(),
        store_id: 'MAS.3 Sede Principal',
        avatar_url: p.avatar_url,
        created_at: p.created_at
    }));

    res.json(users);
}));

/**
 * POST /api/admin/users
 * Registra un nuevo usuario en Supabase Auth y lo sincroniza en public.profiles
 */
router.post('/users', catchAsync(async (req, res) => {
    const { email, password, full_name, role } = req.body;

    if (!email || !password) {
        return res.status(400).json({ error: 'El correo electrónico y la contraseña son obligatorios' });
    }

    if (password.length < 6) {
        return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
    }

    const assignedRole = (role || 'AGENT').toUpperCase();

    logger.info('Admin: Creating new system user', {
        adminId: req.user.id,
        newEmail: email,
        assignedRole
    });

    // 1. Crear usuario en Supabase Auth usando el API Admin
    const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
        email: email.trim().toLowerCase(),
        password: password,
        email_confirm: true,
        user_metadata: {
            full_name: full_name?.trim() || '',
            role: assignedRole
        }
    });

    if (authError) {
        logger.error('Admin: Error creating auth user', authError);
        return res.status(400).json({ error: authError.message });
    }

    const newUserId = authData.user.id;

    // 2. Insertar/Sincronizar en public.profiles
    const profilePayload = {
        id: newUserId,
        email: email.trim().toLowerCase(),
        full_name: full_name?.trim() || 'Sin Nombre',
        role: assignedRole,
        updated_at: new Date().toISOString()
    };

    const { error: profileError } = await supabaseAdmin
        .from('profiles')
        .upsert(profilePayload);

    if (profileError) {
        logger.warn('Admin: Warning creating profile row, auth created', profileError);
    }

    res.status(201).json({
        id: newUserId,
        email: profilePayload.email,
        full_name: profilePayload.full_name,
        role: assignedRole,
        store_id: 'MAS.3 Sede Principal'
    });
}));

/**
 * PUT /api/admin/users/:id
 * Actualiza los datos o rol de un usuario existente
 */
router.put('/users/:id', catchAsync(async (req, res) => {
    const { id } = req.params;
    const { full_name, role, password } = req.body;

    const updates = { updated_at: new Date().toISOString() };
    if (full_name !== undefined) updates.full_name = full_name.trim();
    if (role !== undefined) updates.role = role.toUpperCase();

    // Si se envía nueva contraseña, actualizarla en Supabase Auth
    if (password && password.length >= 6) {
        await supabaseAdmin.auth.admin.updateUserById(id, {
            password,
            user_metadata: {
                full_name: updates.full_name,
                role: updates.role
            }
        });
    }

    const { data: updatedProfile, error } = await supabaseAdmin
        .from('profiles')
        .update(updates)
        .eq('id', id)
        .select()
        .single();

    if (error) {
        logger.error('Admin: Error updating profile', error);
        throw error;
    }

    res.json({
        id: updatedProfile.id,
        email: updatedProfile.email,
        full_name: updatedProfile.full_name,
        role: (updatedProfile.role || 'USER').toUpperCase(),
        store_id: 'MAS.3 Sede Principal'
    });
}));

/**
 * DELETE /api/admin/users/:id
 * Revoca y elimina un usuario de la plataforma
 */
router.delete('/users/:id', catchAsync(async (req, res) => {
    const { id } = req.params;

    if (req.user.id === id) {
        return res.status(400).json({ error: 'Por seguridad, no puedes eliminar tu propio usuario administrador' });
    }

    logger.info('Admin: Deleting user', { adminId: req.user.id, targetUserId: id });

    // 1. Eliminar de Supabase Auth
    const { error: authError } = await supabaseAdmin.auth.admin.deleteUser(id);
    if (authError) {
        logger.error('Admin: Error deleting auth user', authError);
    }

    // 2. Eliminar de public.profiles
    await supabaseAdmin.from('profiles').delete().eq('id', id);

    res.json({ success: true, message: 'Usuario eliminado exitosamente' });
}));

/**
 * GET /api/admin/prompt
 * Obtiene el prompt activo del sistema, si es personalizado y la versión por defecto
 */
router.get('/prompt', catchAsync(async (req, res) => {
    logger.info('Admin: Prompt details requested', { adminId: req.user.id });
    const details = await getPromptDetails();
    res.json(details);
}));

/**
 * PUT /api/admin/prompt
 * Actualiza el prompt del sistema en Supabase y en la memoria del agente
 */
router.put('/prompt', catchAsync(async (req, res) => {
    const { prompt } = req.body;

    if (!prompt || typeof prompt !== 'string' || prompt.trim().length === 0) {
        return res.status(400).json({ error: 'El contenido del prompt no puede estar vacío' });
    }

    logger.info('Admin: Updating system prompt', { adminId: req.user.id, email: req.user.email });
    const result = await saveSystemPrompt(prompt, req.user.email);
    res.json(result);
}));

/**
 * POST /api/admin/prompt/reset
 * Restablece el prompt a la versión de fábrica (system.js)
 */
router.post('/prompt/reset', catchAsync(async (req, res) => {
    logger.info('Admin: Resetting prompt to factory default', { adminId: req.user.id });
    const result = await resetSystemPrompt(req.user.email);
    res.json(result);
}));

/**
 * GET /api/admin/prompt/history
 * Obtiene las últimas 5 versiones del prompt registradas en el historial
 */
router.get('/prompt/history', catchAsync(async (req, res) => {
    logger.info('Admin: Prompt history requested', { adminId: req.user.id });
    const limit = parseInt(req.query.limit, 10) || 5;
    const history = await getPromptHistory(limit);
    res.json(history);
}));

/**
 * POST /api/admin/prompt/analyze-tools
 * Audita el prompt para identificar si le pide a la IA realizar tareas sin herramientas configuradas
 */
router.post('/prompt/analyze-tools', catchAsync(async (req, res) => {
    const { prompt } = req.body;

    if (!prompt || typeof prompt !== 'string' || prompt.trim().length === 0) {
        return res.status(400).json({ error: 'El contenido del prompt es requerido' });
    }

    logger.info('Admin: Prompt tool gap analysis requested', { adminId: req.user.id });
    const analysis = await analyzePromptToolGaps(prompt);
    res.json(analysis);
}));

const VALID_PROMPT_BLOCK_TYPES = new Set(['identity', 'tone', 'guardrail', 'few_shot', 'instruction']);
const BLOCK_KEY_REGEX = /^[a-z0-9_]{2,64}$/;

async function invalidateMastraPromptCache() {
    try {
        const { invalidateDeclarativeCache } = await import('../../dist-engine/mastra/index.js');
        invalidateDeclarativeCache();
    } catch (err) {
        logger.warn('Admin: Could not invalidate Mastra declarative cache', { error: err?.message });
    }
}

async function recordPromptBlockVersion({ blockKey, snapshotBefore, snapshotAfter, changeSummary, createdBy }) {
    try {
        const { data: latest } = await supabaseAdmin
            .from('config_versions')
            .select('version')
            .eq('entity_type', 'prompt_block')
            .eq('entity_id', blockKey)
            .order('version', { ascending: false })
            .limit(1)
            .maybeSingle();

        const nextVersion = Number(latest?.version || 0) + 1;
        await supabaseAdmin.from('config_versions').insert({
            entity_type: 'prompt_block',
            entity_id: blockKey,
            version: nextVersion,
            snapshot_before: snapshotBefore,
            snapshot_after: snapshotAfter,
            change_summary: changeSummary,
            created_by: createdBy || 'admin_panel',
            created_via: 'admin_panel'
        });
    } catch (err) {
        logger.warn('Admin: Could not record prompt_block version snapshot', { blockKey, error: err?.message });
    }
}

/**
 * GET /api/admin/prompt/blocks
 * Lista todos los bloques declarativos de prompt (Mastra) y su vista previa compilada
 */
router.get('/prompt/blocks', catchAsync(async (req, res) => {
    const { data: blocks, error } = await supabaseAdmin
        .from('agent_prompt_blocks')
        .select('*')
        .order('priority', { ascending: true })
        .order('block_key', { ascending: true });

    if (error) throw error;

    let compiledPreview = '';
    try {
        const { compileLayeredSystemPrompt, loadDeclarativeConfig, resolveStageForContext } = await import('../../dist-engine/mastra/index.js');
        const cfg = await loadDeclarativeConfig(true);
        const defaultStage = resolveStageForContext(cfg.stages, '4 - Escribió');
        compiledPreview = compileLayeredSystemPrompt({
            blocks: blocks || [],
            stage: defaultStage,
            clientContext: {
                chatId: 'preview',
                userId: 'preview',
                userPhone: '+573000000000',
                channel: 'whatsapp',
                registeredName: null,
                funnelStage: defaultStage?.label || '4 - Escribió',
                tags: [],
                project: null,
                recentMessages: []
            },
            bookingUrl: cfg.bookingUrl,
            ruleOutcome: {
                recommendedStage: null,
                blockQuotation: false,
                allowBooking: null,
                estimatedRangeCop: null,
                triggeredRules: [],
                notesForAgent: []
            }
        });
    } catch (err) {
        logger.warn('Admin: Could not compile prompt preview', { error: err?.message });
    }

    res.json({
        success: true,
        blocks: blocks || [],
        compiled_preview: compiledPreview
    });
}));

/**
 * POST /api/admin/prompt/blocks
 * Crea un nuevo bloque declarativo de prompt en agent_prompt_blocks
 */
router.post('/prompt/blocks', catchAsync(async (req, res) => {
    const { block_key, block_type, title, content, priority = 100, is_active = true } = req.body || {};

    const normalizedKey = String(block_key || '').trim().toLowerCase();
    if (!BLOCK_KEY_REGEX.test(normalizedKey)) {
        return res.status(400).json({ error: 'block_key debe ser snake_case en minúsculas (2 a 64 caracteres, solo letras, números y _)' });
    }
    if (!VALID_PROMPT_BLOCK_TYPES.has(block_type)) {
        return res.status(400).json({ error: 'block_type inválido. Usa: identity, tone, guardrail, instruction o few_shot' });
    }
    if (!title || String(title).trim().length < 2) {
        return res.status(400).json({ error: 'El título es obligatorio (mínimo 2 caracteres)' });
    }
    if (!content || String(content).trim().length < 3) {
        return res.status(400).json({ error: 'El contenido del bloque no puede estar vacío' });
    }

    const row = {
        block_key: normalizedKey,
        block_type,
        title: String(title).trim(),
        content: String(content).trim(),
        priority: Math.max(1, Math.min(999, Number(priority) || 100)),
        is_active: Boolean(is_active),
        version: 1,
        updated_at: new Date().toISOString()
    };

    const { data, error } = await supabaseAdmin
        .from('agent_prompt_blocks')
        .insert(row)
        .select('*')
        .single();

    if (error) {
        if (error.code === '23505') {
            return res.status(409).json({ error: `Ya existe un bloque con clave "${normalizedKey}"` });
        }
        throw error;
    }

    await recordPromptBlockVersion({
        blockKey: normalizedKey,
        snapshotBefore: null,
        snapshotAfter: data,
        changeSummary: `Bloque de prompt creado desde Panel Admin: ${data.title}`,
        createdBy: req.user.email
    });
    await invalidateMastraPromptCache();

    logger.info('Admin: Created prompt block', { adminEmail: req.user.email, blockKey: normalizedKey });
    res.status(201).json({ success: true, block: data });
}));

/**
 * PUT /api/admin/prompt/blocks/:blockKey
 * Actualiza un bloque existente en agent_prompt_blocks
 */
router.put('/prompt/blocks/:blockKey', catchAsync(async (req, res) => {
    const blockKey = String(req.params.blockKey || '').trim();
    const { block_type, title, content, priority, is_active } = req.body || {};

    const { data: existing, error: fetchErr } = await supabaseAdmin
        .from('agent_prompt_blocks')
        .select('*')
        .eq('block_key', blockKey)
        .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!existing) {
        return res.status(404).json({ error: `No se encontró el bloque "${blockKey}"` });
    }

    const updates = {
        version: Number(existing.version || 1) + 1,
        updated_at: new Date().toISOString()
    };

    if (block_type !== undefined) {
        if (!VALID_PROMPT_BLOCK_TYPES.has(block_type)) {
            return res.status(400).json({ error: 'block_type inválido' });
        }
        updates.block_type = block_type;
    }
    if (title !== undefined) {
        if (String(title).trim().length < 2) {
            return res.status(400).json({ error: 'El título debe tener al menos 2 caracteres' });
        }
        updates.title = String(title).trim();
    }
    if (content !== undefined) {
        if (String(content).trim().length < 3) {
            return res.status(400).json({ error: 'El contenido no puede estar vacío' });
        }
        updates.content = String(content).trim();
    }
    if (priority !== undefined) {
        updates.priority = Math.max(1, Math.min(999, Number(priority) || existing.priority || 100));
    }
    if (is_active !== undefined) {
        updates.is_active = Boolean(is_active);
    }

    const { data: updated, error: updateErr } = await supabaseAdmin
        .from('agent_prompt_blocks')
        .update(updates)
        .eq('block_key', blockKey)
        .select('*')
        .single();

    if (updateErr) throw updateErr;

    await recordPromptBlockVersion({
        blockKey,
        snapshotBefore: existing,
        snapshotAfter: updated,
        changeSummary: `Bloque de prompt editado desde Panel Admin: ${updated.title}`,
        createdBy: req.user.email
    });
    await invalidateMastraPromptCache();

    logger.info('Admin: Updated prompt block', { adminEmail: req.user.email, blockKey, version: updated.version });
    res.json({ success: true, block: updated });
}));

/**
 * DELETE /api/admin/prompt/blocks/:blockKey
 * Elimina un bloque de agent_prompt_blocks
 */
router.delete('/prompt/blocks/:blockKey', catchAsync(async (req, res) => {
    const blockKey = String(req.params.blockKey || '').trim();

    const { data: existing, error: fetchErr } = await supabaseAdmin
        .from('agent_prompt_blocks')
        .select('*')
        .eq('block_key', blockKey)
        .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!existing) {
        return res.status(404).json({ error: `No se encontró el bloque "${blockKey}"` });
    }

    const { error: delErr } = await supabaseAdmin
        .from('agent_prompt_blocks')
        .delete()
        .eq('block_key', blockKey);

    if (delErr) throw delErr;

    await recordPromptBlockVersion({
        blockKey,
        snapshotBefore: existing,
        snapshotAfter: { ...existing, is_active: false, deleted: true },
        changeSummary: `Bloque de prompt eliminado desde Panel Admin: ${existing.title}`,
        createdBy: req.user.email
    });
    await invalidateMastraPromptCache();

    logger.info('Admin: Deleted prompt block', { adminEmail: req.user.email, blockKey });
    res.json({ success: true, deleted: blockKey });
}));

/**
 * POST /api/admin/prospecting/scan
 * Ejecuta el escaneo de proyectos residenciales en Bogotá y Cundinamarca por año y semestre
 */
router.post('/prospecting/scan', catchAsync(async (req, res) => {
    const { city = 'Bogotá', year = '2026', semester = 'all', strata = [4, 5, 6], month } = req.body;
    logger.info('Admin: Residential prospecting scan requested', {
        adminId: req.user.id,
        city,
        year,
        semester,
        strata,
        month
    });

    const projects = await scanResidentialProjects({ city, year, semester, strata, month });
    res.json({
        success: true,
        count: projects.length,
        projects
    });
}));

/**
 * GET /api/admin/prospecting/history
 * Obtiene la lista de proyectos inmobiliarios descubiertos
 */
router.get('/prospecting/history', catchAsync(async (req, res) => {
    const { city, year, semester, month, search } = req.query;
    logger.info('Admin: Prospecting history requested', { adminId: req.user.id, city, year, semester, month, search });
    const projects = await getScoutedProjectsHistory({ city, year, semester, month, search });
    res.json({
        success: true,
        count: projects.length,
        projects
    });
}));

/**
 * POST /api/admin/prospecting/search-project
 * Busca proyectos exclusivamente en la base de datos local (Supabase).
 * No consulta internet (Google Serper).
 */
router.post('/prospecting/search-project', catchAsync(async (req, res) => {
    const { projectName, city } = req.body;
    logger.info('Admin: Search local project requested', { adminId: req.user.id, projectName, city });
    const projects = await searchLocalScoutedProjects({ projectName, city });
    res.json({
        success: true,
        count: projects.length,
        projects
    });
}));

/**
 * POST /api/admin/prospecting/clear-all
 * Vacía por completo la lista de proyectos de prospección
 */
router.post('/prospecting/clear-all', catchAsync(async (req, res) => {
    logger.info('Admin: Clear all scouted projects requested', { adminId: req.user.id });
    const result = await clearAllScoutedProjects();
    res.json(result);
}));

/**
 * DELETE /api/admin/prospecting/:id
 * Descarta o elimina un proyecto de la lista de prospección
 */
router.delete('/prospecting/:id', catchAsync(async (req, res) => {
    const { id } = req.params;
    logger.info('Admin: Deleting scouted project', { adminId: req.user.id, projectId: id });
    const result = await deleteScoutedProject(id);
    res.json(result);
}));

/**
 * GET /api/admin/prospecting/:id/leads
 * Obtiene la lista de personas (leads) interesadas o asociadas a este proyecto
 */
router.get('/prospecting/:id/leads', catchAsync(async (req, res) => {
    const { id } = req.params;
    logger.info('Admin: Project leads requested', { adminId: req.user.id, projectId: id });
    const leads = await getProjectLeads(id);
    res.json({
        success: true,
        count: leads.length,
        leads
    });
}));

export default router;
