-- Fase 0: Esquema declarativo versionado para Agente Comercial + Copilot Guiado
-- Copia espejo de la migración phase0_declarative_agent_schema

-- 1. Catálogo dinámico de etapas/categorías del CRM
CREATE TABLE IF NOT EXISTS public.crm_stages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  label text NOT NULL UNIQUE,
  description text,
  sort_order integer NOT NULL DEFAULT 0,
  color text NOT NULL DEFAULT '#64748b',
  playbook_prompt text NOT NULL DEFAULT '',
  allowed_tools text[] NOT NULL DEFAULT '{}'::text[],
  is_system boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Bloques modulares del prompt del agente comercial
CREATE TABLE IF NOT EXISTS public.agent_prompt_blocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  block_key text NOT NULL UNIQUE,
  block_type text NOT NULL CHECK (block_type IN ('identity', 'tone', 'guardrail', 'few_shot', 'instruction')),
  title text NOT NULL,
  content text NOT NULL,
  priority integer NOT NULL DEFAULT 100,
  is_active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1,
  updated_by uuid REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 3. Reglas de negocio deterministas
CREATE TABLE IF NOT EXISTS public.business_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_key text NOT NULL UNIQUE,
  name text NOT NULL,
  category text NOT NULL,
  description text,
  condition_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  action_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  priority integer NOT NULL DEFAULT 100,
  is_active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1,
  updated_by uuid REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 4. Flujos declarativos por eventos de dominio (Temporal)
CREATE TABLE IF NOT EXISTS public.event_automations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  description text,
  event_type text NOT NULL CHECK (event_type IN ('stage.changed', 'appointment.scheduled', 'chat.inactivity', 'lead.created', 'payment.received', 'custom')),
  filter_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1,
  created_by uuid REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 5. Historial centralizado de versiones y rollbacks
CREATE TABLE IF NOT EXISTS public.config_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type text NOT NULL CHECK (entity_type IN ('crm_stage', 'prompt_block', 'business_rule', 'event_automation', 'custom_tool', 'system_setting')),
  entity_id text NOT NULL,
  version integer NOT NULL,
  snapshot_before jsonb,
  snapshot_after jsonb NOT NULL,
  change_summary text NOT NULL,
  eval_report jsonb,
  created_by uuid REFERENCES public.profiles(id),
  created_via text NOT NULL DEFAULT 'manual' CHECK (created_via IN ('manual', 'copilot', 'migration', 'rollback')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Índices
CREATE INDEX IF NOT EXISTS idx_agent_prompt_blocks_updated_by ON public.agent_prompt_blocks(updated_by);
CREATE INDEX IF NOT EXISTS idx_business_rules_updated_by ON public.business_rules(updated_by);
CREATE INDEX IF NOT EXISTS idx_event_automations_created_by ON public.event_automations(created_by);
CREATE INDEX IF NOT EXISTS idx_event_automations_event_type ON public.event_automations(event_type);
CREATE INDEX IF NOT EXISTS idx_config_versions_entity ON public.config_versions(entity_type, entity_id, version DESC);
CREATE INDEX IF NOT EXISTS idx_config_versions_created_by ON public.config_versions(created_by);

-- RLS habilitado y lectura únicamente para usuarios autenticados (escrituras por service_role)
ALTER TABLE public.crm_stages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_prompt_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_automations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.config_versions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "authenticated_select_crm_stages"
  ON public.crm_stages FOR SELECT TO authenticated USING (true);

CREATE POLICY "authenticated_select_agent_prompt_blocks"
  ON public.agent_prompt_blocks FOR SELECT TO authenticated USING (true);

CREATE POLICY "authenticated_select_business_rules"
  ON public.business_rules FOR SELECT TO authenticated USING (true);

CREATE POLICY "authenticated_select_event_automations"
  ON public.event_automations FOR SELECT TO authenticated USING (true);

CREATE POLICY "authenticated_select_config_versions"
  ON public.config_versions FOR SELECT TO authenticated USING (true);
