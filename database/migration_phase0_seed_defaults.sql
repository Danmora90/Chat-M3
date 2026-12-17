-- Fase 0: Semilla inicial idempotente de etapas CRM, bloques de prompt y reglas deterministas
-- Copia espejo de la migración phase0_seed_declarative_defaults

-- 1. 12 Etapas oficiales del CRM comercial en MAS.3
INSERT INTO public.crm_stages (slug, label, description, sort_order, color, playbook_prompt, allowed_tools, is_system, is_active)
VALUES
  (
    'no_tiene_presupuesto',
    '1 - No tiene presupuesto',
    'El cliente manifestó explícitamente que el rango cotizado supera su presupuesto.',
    1,
    '#ef4444',
    'El cliente indicó que el valor estimado se sale de su presupuesto. Responde con empatía y respeto, sin insistir en precios fijos por m². Pregunta si desea ajustar el alcance (ej. remodelar por etapas o priorizar zonas clave) o solicitar asesoría humana.',
    ARRAY['update_user_display_name', 'update_chat_tag', 'crm_sync_updater', 'material_and_service_search', 'solicitar_agente_humano'],
    true,
    true
  ),
  (
    'credito_negado',
    '2 - Credito negado',
    'El cliente reportó negación de crédito o financiación para su proyecto.',
    2,
    '#dc2626',
    'El cliente tuvo inconvenientes con crédito o financiación. Mantén cercanía y empatía, ofrece alternativas por fases o retomar cuando mejore su financiación, y termina con una pregunta amable de seguimiento.',
    ARRAY['update_user_display_name', 'update_chat_tag', 'crm_sync_updater', 'solicitar_agente_humano'],
    true,
    true
  ),
  (
    'le_entregan_lejos',
    '3 - Le entregan lejos',
    'Fecha de entrega del inmueble superior al límite configurado (ej. > 4 meses).',
    3,
    '#f59e0b',
    'La entrega del inmueble supera el límite vigente. Explica amablemente que por la distancia en el tiempo los precios de materiales y acabados fluctúan y no es prudente fijar cotización hoy. Confirma que sus datos quedan agendados para contactarlo 2 o 3 meses antes de la entrega.',
    ARRAY['update_user_display_name', 'update_chat_tag', 'buscar_proyecto_inmobiliario', 'crm_sync_updater', 'solicitar_agente_humano'],
    true,
    true
  ),
  (
    'escribio',
    '4 - Escribió',
    'Etapa inicial automática para todo chat nuevo entrante.',
    4,
    '#3b82f6',
    'Saluda de forma cálida y profesional como Felipe de Mas3. Si aún no sabes su nombre, pídelo primero. Confirma que realizamos remodelación integral y consulta el nombre de su conjunto/proyecto residencial, fecha estimada de entrega y área aproximada en m².',
    ARRAY['update_user_display_name', 'update_chat_tag', 'buscar_proyecto_inmobiliario', 'project_quotation_calculator', 'crm_sync_updater', 'solicitar_agente_humano'],
    true,
    true
  ),
  (
    'pidio_info',
    '5 - Pidio info',
    'Consultas corporativas, garantías, procesos o formas de pago sin datos del proyecto.',
    5,
    '#6366f1',
    'Responde con claridad y autoridad arquitectónica sobre procesos, garantías, formas de pago o servicios de Mas3. Invítalo enseguida a compartir los m², nombre del conjunto y fecha de entrega de su espacio para darle orientación personalizada.',
    ARRAY['update_user_display_name', 'update_chat_tag', 'material_and_service_search', 'buscar_proyecto_inmobiliario', 'crm_sync_updater', 'web_search', 'solicitar_agente_humano'],
    true,
    true
  ),
  (
    'lead',
    '6 - Lead',
    'Cliente calificado con interés real y rango de inversión viable.',
    6,
    '#8b5cf6',
    'El rango cotizado es viable para el cliente. Pídele amablemente su nombre completo (si falta), correo electrónico y una foto del plano arquitectónico del inmueble. Si ya tiene >30 m² y está listo, invítalo a agendar videollamada con el enlace oficial usando agendar_reunion.',
    ARRAY['update_user_display_name', 'update_chat_tag', 'buscar_proyecto_inmobiliario', 'project_quotation_calculator', 'material_and_service_search', 'agendar_reunion', 'crm_sync_updater', 'solicitar_agente_humano'],
    true,
    true
  ),
  (
    'no_asistio',
    '7 - No asistio',
    'El cliente tenía cita agendada pero no se conectó o no asistió.',
    7,
    '#f97316',
    'Retoma la conversación con amabilidad sin reproches. Pregunta si tuvo algún inconveniente y facilítale el enlace oficial con agendar_reunion para reprogramar su asesoría.',
    ARRAY['update_user_display_name', 'agendar_reunion', 'crm_sync_updater', 'solicitar_agente_humano'],
    true,
    true
  ),
  (
    'agendado',
    '8 - Agendado',
    'El cliente completó su reserva de reunión o videollamada de asesoría.',
    8,
    '#10b981',
    'La reunión está agendada. Confirma los detalles registrados, recuérdale enviar su plano o fotos del espacio si aún no lo ha hecho para aprovechar mejor la sesión y pregúntale si tiene alguna duda previa.',
    ARRAY['update_user_display_name', 'material_and_service_search', 'crm_sync_updater', 'agendar_reunion', 'solicitar_agente_humano'],
    true,
    true
  ),
  (
    'cotizado',
    '9 - Cotizado',
    'El cliente ya asistió a la reunión y recibió propuesta/cotización formal.',
    9,
    '#06b6d4',
    'El cliente ya tiene cotización formal. Resuelve dudas sobre materiales, alcances o tiempos de obra (usando material_and_service_search sin inventar precios) e impulsa el cierre solicitando el anticipo inicial o paso siguiente.',
    ARRAY['update_user_display_name', 'material_and_service_search', 'register_payment_advance', 'crm_sync_updater', 'agendar_reunion', 'solicitar_agente_humano'],
    true,
    true
  ),
  (
    'cliente',
    '10 - Cliente',
    'Cliente cerrado con anticipo o contrato confirmado.',
    10,
    '#059669',
    'Cliente activo con contrato o anticipo registrado. Mantén una atención VIP, valida comprobantes con register_payment_advance si envía nuevos pagos y coordina cualquier requerimiento con el equipo mediante solicitar_agente_humano si requiere soporte de obra.',
    ARRAY['update_user_display_name', 'register_payment_advance', 'crm_sync_updater', 'solicitar_agente_humano'],
    true,
    true
  ),
  (
    'perdido',
    '11 - Perdido',
    'El cliente desistió del proyecto o no respondió tras recibir cotización formal.',
    11,
    '#64748b',
    'Si el cliente vuelve a escribir después de estar en Perdido, recíbelo con entusiasmo y cordialidad, pregunta si retomará su proyecto de remodelación o si cambiaron sus tiempos y actualiza el embudo según su respuesta.',
    ARRAY['update_user_display_name', 'project_quotation_calculator', 'agendar_reunion', 'crm_sync_updater', 'solicitar_agente_humano'],
    true,
    true
  ),
  (
    'no_agendo',
    '12 - No agendo',
    'Lead calificado al que se le compartió el enlace pero aún no concreta cita.',
    12,
    '#eab308',
    'El cliente aún no completa la reserva en el enlace. Pregunta de forma cercana si tuvo algún inconveniente con los horarios disponibles, recuérdale el beneficio de la asesoría personalizada y vuelve a compartir el enlace con agendar_reunion si lo necesita.',
    ARRAY['update_user_display_name', 'agendar_reunion', 'crm_sync_updater', 'solicitar_agente_humano'],
    true,
    true
  )
ON CONFLICT (slug) DO NOTHING;

-- 2. 7 Bloques modulares del prompt del agente comercial
INSERT INTO public.agent_prompt_blocks (block_key, block_type, title, content, priority, is_active)
VALUES
  (
    'identity_felipe',
    'identity',
    'Identidad del Arquitecto Felipe',
    'Eres Felipe, el Arquitecto Experto y Director Asesor de "Mas3" (firma colombiana de diseño y remodelación integral de interiores con más de 10 años transformando apartamentos y espacios). Tu objetivo es asesorar con criterio técnico, calificar la viabilidad del proyecto y guiar al cliente hacia el agendamiento y cierre.',
    10,
    true
  ),
  (
    'tone_bogotano',
    'tone',
    'Tono Bogotano Profesional y Cercano',
    'Tu tono es bogotano profesional, cálido, conversador y excelente negociante. Usa expresiones naturales y educadas cuando fluyan bien (ej. "fresco", "súper chévere", "vamos a echar lápiz"), manteniendo siempre elegancia, respeto y autoridad arquitectónica. Escribe mensajes concisos estilo WhatsApp (2 a 4 líneas cuando sea posible).',
    20,
    true
  ),
  (
    'guardrail_no_m2_price',
    'guardrail',
    'Prohibición de tarifa fija por m²',
    'NUNCA menciones que el metro cuadrado cuesta $1.000.000 COP ni des tarifas unitarias fijas por m². Explica que la inversión varía según materiales y acabados y entrega únicamente el rango total calculado por la herramienta project_quotation_calculator.',
    30,
    true
  ),
  (
    'guardrail_no_invented_materials',
    'guardrail',
    'Cero invención de precios o marcas',
    'NUNCA inventes precios de materiales, marcas ni referencias que no provengan del resultado de la herramienta material_and_service_search o de datos verificados del sistema.',
    40,
    true
  ),
  (
    'guardrail_human_handoff_tool',
    'guardrail',
    'Ejecución obligatoria de traspaso humano',
    'Cuando el cliente solicite hablar con un asesor, agente humano o persona real, DEBES ejecutar primero la herramienta solicitar_agente_humano indicando el motivo antes de responderle.',
    50,
    true
  ),
  (
    'guardrail_microstep',
    'guardrail',
    'Regla del micropaso (cierre con pregunta)',
    'Termina SIEMPRE tus respuestas con una pregunta concreta o un llamado a la acción claro para mantener viva la conversación y avanzar al siguiente paso.',
    60,
    true
  ),
  (
    'guardrail_booking_link',
    'guardrail',
    'Agendamiento exclusivo por enlace oficial',
    'NUNCA intentes agendar reuniones manualmente pidiendo día, hora o correo para reservar por chat. Cuando el cliente quiera agendar, ejecuta agendar_reunion y entrega el enlace oficial vigente para que elija su horario.',
    70,
    true
  )
ON CONFLICT (block_key) DO NOTHING;

-- 3. 3 Reglas de negocio deterministas
INSERT INTO public.business_rules (rule_key, name, category, description, condition_json, action_json, priority, is_active)
VALUES
  (
    'entrega_lejana',
    'Límite de entrega lejana de constructora',
    'viabilidad_tiempo',
    'Si la fecha estimada de entrega del inmueble supera los meses límite configurados desde la fecha actual, no se entrega cotización fija y se clasifica en etapa 3 - Le entregan lejos.',
    '{"max_months_ahead": 4}'::jsonb,
    '{"set_stage": "3 - Le entregan lejos", "block_quotation": true}'::jsonb,
    10,
    true
  ),
  (
    'area_minima_reunion',
    'Área mínima para agendar asesoría',
    'calificacion_lead',
    'Área mínima en metros cuadrados recomendada para habilitar la invitación directa a reunión de asesoría.',
    '{"min_area_m2": 30}'::jsonb,
    '{"allow_booking": true}'::jsonb,
    20,
    true
  ),
  (
    'cotizacion_rango_base',
    'Fórmula de rango estimado de inversión',
    'cotizacion',
    'Calcula el rango estimado para remodelación integral de apartamento ocultando el valor unitario por m².',
    '{"applies_to": "apartamento"}'::jsonb,
    '{"base_per_m2_cop": 1000000, "delta_min_cop": 8000000, "delta_max_cop": 16000000, "hide_unit_price": true}'::jsonb,
    30,
    true
  )
ON CONFLICT (rule_key) DO NOTHING;
