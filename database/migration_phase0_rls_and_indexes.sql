-- Fase 0: Blindaje RLS e índices de claves foráneas en Supabase (proyecto Mas3)
-- Copia espejo de la migración phase0_rls_and_fk_indexes

-- 1. Activar RLS en las 8 tablas públicas sin RLS
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.checkpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.materials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.services ENABLE ROW LEVEL SECURITY;

-- 2. Políticas RLS seguras (bloquean anon; mantienen frontend autenticado y backend service_role)
CREATE POLICY "authenticated_all_chats"
  ON public.chats
  FOR ALL
  TO authenticated
  USING (true)
  WITH CHECK (true);

CREATE POLICY "authenticated_all_messages"
  ON public.messages
  FOR ALL
  TO authenticated
  USING (true)
  WITH CHECK (true);

CREATE POLICY "authenticated_select_users"
  ON public.users
  FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY "authenticated_select_projects"
  ON public.projects
  FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY "authenticated_select_payments"
  ON public.payments
  FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY "authenticated_select_materials"
  ON public.materials
  FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY "authenticated_select_services"
  ON public.services
  FOR SELECT
  TO authenticated
  USING (true);

-- public.checkpoints queda con RLS activo sin políticas para anon/authenticated (solo service_role)

-- 3. Índices en las 13 claves foráneas sin índice
CREATE INDEX IF NOT EXISTS idx_automation_queue_flow_id ON public.automation_queue(flow_id);
CREATE INDEX IF NOT EXISTS idx_chats_assigned_agent_id ON public.chats(assigned_agent_id);
CREATE INDEX IF NOT EXISTS idx_custom_tools_created_by ON public.custom_tools(created_by);
CREATE INDEX IF NOT EXISTS idx_maschat_channels_created_by ON public.maschat_channels(created_by);
CREATE INDEX IF NOT EXISTS idx_maschat_members_user_id ON public.maschat_members(user_id);
CREATE INDEX IF NOT EXISTS idx_maschat_messages_channel_id ON public.maschat_messages(channel_id);
CREATE INDEX IF NOT EXISTS idx_maschat_messages_sender_id ON public.maschat_messages(sender_id);
CREATE INDEX IF NOT EXISTS idx_messages_user_id ON public.messages(user_id);
CREATE INDEX IF NOT EXISTS idx_notifications_user_id ON public.notifications(user_id);
CREATE INDEX IF NOT EXISTS idx_payments_project_id ON public.payments(project_id);
CREATE INDEX IF NOT EXISTS idx_projects_chat_id ON public.projects(chat_id);
CREATE INDEX IF NOT EXISTS idx_tasks_assigned_to ON public.tasks(assigned_to);
CREATE INDEX IF NOT EXISTS idx_tasks_created_by ON public.tasks(created_by);
