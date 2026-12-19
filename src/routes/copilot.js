import express from 'express';
import { authMiddleware, requireRole } from '../middleware/authMiddleware.js';
import { adminCopilotService } from '../services/adminCopilotService.js';
import { supabaseAdmin } from '../services/supabase.js';
import { logger } from '../middleware/logger.js';
import { catchAsync } from '../utils/errors.js';

const router = express.Router();

// Todas las rutas del Copilot requieren autenticación y rol ADMIN
router.use(authMiddleware);
router.use(requireRole('ADMIN'));

function isMastraCopilotEnabled() {
    return process.env.USE_LEGACY_COPILOT !== 'true';
}

async function loadCopilotEngine() {
    return import('../../dist-engine/copilot/index.js');
}

async function loadMastraEngine() {
    return import('../../dist-engine/mastra/index.js');
}

/**
 * POST /api/admin/copilot/chat
 * Procesa un turno de conversación del administrador con el Copilot
 */
router.post('/chat', catchAsync(async (req, res) => {
    const { message, sessionId: customSessionId } = req.body;

    if (!message || typeof message !== 'string' || message.trim().length === 0) {
        return res.status(400).json({ error: 'El mensaje es requerido' });
    }

    const sessionId = customSessionId || `admin_web_${req.user.id}`;
    const adminContext = {
        adminId: req.user.id,
        adminEmail: req.user.email,
        adminRole: req.user.role,
        source: 'web'
    };

    logger.info('AdminCopilot: Web chat request received', {
        adminId: req.user.id,
        sessionId,
        engine: isMastraCopilotEnabled() ? 'mastra' : 'legacy',
        messagePreview: message.slice(0, 80)
    });

    if (isMastraCopilotEnabled()) {
        const { runCopilotTurn } = await loadCopilotEngine();
        const result = await runCopilotTurn({
            sessionId,
            message,
            adminContext
        });

        const generatedFiles = (result.executedTools || [])
            .map((t) => t?.result)
            .filter((r) => r && r.exportId && r.downloadPath)
            .map((r) => ({
                exportId: r.exportId,
                filename: r.filename,
                format: r.format,
                mimeType: r.mimeType,
                sizeBytes: r.sizeBytes,
                rowCount: r.rowCount,
                downloadPath: r.downloadPath,
            }));

        return res.json({
            success: true,
            reply: result.reply,
            executedTools: result.executedTools,
            sessionId: result.sessionId,
            pendingProposal: result.pendingProposal || null,
            generatedFiles
        });
    }

    const result = await adminCopilotService.chat({
        sessionId,
        message,
        adminContext
    });

    res.json({
        success: true,
        reply: result.reply,
        executedTools: result.executedTools,
        sessionId: result.sessionId,
        pendingProposal: null
    });
}));

/**
 * GET /api/admin/copilot/history
 * Obtiene el historial de conversación del administrador
 */
router.get('/history', catchAsync(async (req, res) => {
    const sessionId = req.query.sessionId || `admin_web_${req.user.id}`;
    let messages;

    if (isMastraCopilotEnabled()) {
        const { getCopilotSessionMessages } = await loadCopilotEngine();
        messages = getCopilotSessionMessages(sessionId);
    } else {
        messages = adminCopilotService.getSessionMessages(sessionId);
    }

    res.json({
        success: true,
        sessionId,
        messages
    });
}));

/**
 * POST /api/admin/copilot/clear
 * Reinicia la sesión conversacional del administrador
 */
router.post('/clear', catchAsync(async (req, res) => {
    const sessionId = req.body?.sessionId || `admin_web_${req.user.id}`;

    if (isMastraCopilotEnabled()) {
        const { clearCopilotSession } = await loadCopilotEngine();
        clearCopilotSession(sessionId);
    } else {
        adminCopilotService.clearSession(sessionId);
    }

    res.json({
        success: true,
        message: 'Sesión del Copilot reiniciada correctamente',
        sessionId
    });
}));

/**
 * GET /api/admin/copilot/config
 * Devuelve el estado declarativo completo actual (etapas, bloques, reglas, automatizaciones)
 */
router.get('/config', catchAsync(async (req, res) => {
    const { loadDeclarativeConfig } = await loadMastraEngine();
    const [declarative, automationsRes, toolsRes] = await Promise.all([
        loadDeclarativeConfig(true),
        supabaseAdmin.from('event_automations').select('*').order('created_at', { ascending: false }),
        supabaseAdmin.from('custom_tools').select('*').order('created_at', { ascending: false })
    ]);

    res.json({
        success: true,
        data: {
            ...declarative,
            eventAutomations: automationsRes.data || [],
            customTools: toolsRes.data || []
        }
    });
}));

/**
 * POST /api/admin/copilot/proposals/:proposalId/approve
 * Aprueba y aplica en producción una propuesta generada por el Copilot
 */
router.post('/proposals/:proposalId/approve', catchAsync(async (req, res) => {
    const { proposalId } = req.params;
    const { applyDeclarativeChange } = await loadCopilotEngine();

    const applied = await applyDeclarativeChange(proposalId, {
        adminId: req.user.id,
        adminEmail: req.user.email,
        source: 'web'
    });

    res.json({
        success: true,
        ...applied
    });
}));

/**
 * POST /api/admin/copilot/proposals/:proposalId/reject
 * Descarta una propuesta pendiente
 */
router.post('/proposals/:proposalId/reject', catchAsync(async (req, res) => {
    const { proposalId } = req.params;
    const { rejectPendingProposal } = await loadCopilotEngine();
    const rejected = rejectPendingProposal(proposalId);

    res.json({
        success: true,
        rejected
    });
}));

/**
 * GET /api/admin/copilot/versions
 * Lista el historial de versiones de configuración
 */
router.get('/versions', catchAsync(async (req, res) => {
    const { listConfigVersions } = await loadCopilotEngine();
    const entityType = req.query.entityType || undefined;
    const limit = req.query.limit ? Number(req.query.limit) : 30;
    const versions = await listConfigVersions({ entityType, limit });

    res.json({
        success: true,
        data: versions
    });
}));

/**
 * POST /api/admin/copilot/versions/:versionId/rollback
 * Revierte una versión previa en 1 clic
 */
router.post('/versions/:versionId/rollback', catchAsync(async (req, res) => {
    const { versionId } = req.params;
    const { rollbackConfigVersion } = await loadCopilotEngine();

    const result = await rollbackConfigVersion(versionId, {
        adminId: req.user.id,
        adminEmail: req.user.email,
        source: 'web'
    });

    res.json({
        success: true,
        ...result
    });
}));

/**
 * GET /api/admin/copilot/exports/:exportId
 * Descarga un archivo generado por el Copilot (.csv, .docx, .pdf, .pptx)
 */
router.get('/exports/:exportId', catchAsync(async (req, res) => {
    const { exportId } = req.params;
    const { getExportedDocument } = await loadCopilotEngine();
    const record = getExportedDocument(exportId);

    if (!record) {
        return res.status(404).json({ error: 'El archivo solicitado expiró o no existe. Pídele al Copilot que lo genere de nuevo.' });
    }

    res.setHeader('Content-Type', record.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${record.filename}"`);
    res.setHeader('Content-Length', String(record.buffer.byteLength));
    res.send(record.buffer);
}));

export default router;
