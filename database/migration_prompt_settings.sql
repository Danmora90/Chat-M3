-- ============================================================================
-- Migración: Configuración del System Prompt e Historial de Versiones
-- Tablas: public.system_settings y public.prompt_history
-- Idempotente (seguro de ejecutar múltiples veces en Supabase)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.system_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_by TEXT
);

CREATE TABLE IF NOT EXISTS public.prompt_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    prompt TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_prompt_history_created_at
    ON public.prompt_history (created_at DESC);
