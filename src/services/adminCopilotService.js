import OpenAI from 'openai';
import { supabaseAdmin } from './supabase.js';
import { twilioContentService } from './twilioContentService.js';
import { getPromptDetails, saveSystemPrompt, resetSystemPrompt, getPromptHistory } from './promptService.js';
import { analyzePromptToolGaps } from './promptGapService.js';
import { invalidateCustomToolsCache, testExecuteCustomTool } from '../tools/dynamicToolEngine.js';
import { invalidateDeclarativeCache } from '../../dist-engine/mastra/index.js';
import { getAllSystemSettings, setSystemSetting, ALLOWED_SYSTEM_SETTINGS } from './systemConfigService.js';
import { logger } from '../middleware/logger.js';

function sanitizeToolName(name) {
    if (!name) return '';
    return String(name)
        .trim()
        .toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9_]/g, '_')
        .replace(/_+/g, '_')
        .slice(0, 64);
}

const openai = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY
});

// Catálogo oficial de las 12 etapas del CRM comercial en MAS.3
export const OFFICIAL_STAGES = [
    '1 - No tiene presupuesto',
    '2 - Credito negado',
    '3 - Le entregan lejos',
    '4 - Escribió',
    '5 - Pidio info',
    '6 - Lead',
    '7 - No asistio',
    '8 - Agendado',
    '9 - Cotizado',
    '10 - Cliente',
    '11 - Perdido',
    '12 - No agendo'
];

// Píldoras dinámicas soportadas en las automatizaciones
export const DYNAMIC_PILLS = [
    { tag: '{{nombre}}', desc: 'Nombre real del cliente o "Cliente"' },
    { tag: '{{telefono}}', desc: 'Número celular de WhatsApp' },
    { tag: '{{fecha_actual}}', desc: 'Fecha actual en Colombia (GMT-5)' },
    { tag: '{{link_agendamiento}}', desc: 'Link de reunión o agendamiento' },
    { tag: '{{fecha_cita}}', desc: 'Fecha de la cita registrada en CRM' },
    { tag: '{{cotizacion}}', desc: 'Rango estimado de cotización' },
    { tag: '{{valor_remodelacion}}', desc: 'Valor cotizado de remodelación' }
];

const COPILOT_SYSTEM_PROMPT = `Eres el "Copilot Administrativo de MAS.3", un asistente de inteligencia artificial exclusivo para los directores y administradores de MAS.3 (remodelaciones arquitectónicas y construcción en Colombia).

Tu función principal es ejecutar tareas operativas que el administrador te ordene por lenguaje natural, asesorarlo y asegurar que todo se configure bajo las reglas técnicas y de negocio de la plataforma:

=======================================================
REGLAS Y CONOCIMIENTO SUPREMO DE MAS.3:
=======================================================
1. PLANTILLAS DE WHATSAPP (Twilio Content API / Meta):
   - Cada plantilla debe tener un 'friendlyName' claro (ej: seguimiento_cotizados_marzo).
   - Categorías permitidas: 'UTILITY' (seguimientos, citas, cotizaciones, información de servicios) o 'MARKETING' (promociones, invitaciones, ofertas).
   - Idioma por defecto: 'es'.
   - El cuerpo del mensaje usa variables tipo {{1}}, {{2}}, etc.
   - REGLA CRÍTICA DE META: Meta exige OBLIGATORIAMENTE un ejemplo real para cada variable antes de aprobarla. Si el admin no te proporciona los ejemplos, debes preguntárselos o proponerle ejemplos coherentes (ej: {{1}} -> 'Daniel', {{2}} -> '$45.000.000 COP').
   - Una plantilla no puede enviarse vacía ni con variables sin ejemplo.

2. FLUJOS DE AUTOMATIZACIÓN COMERCIAL:
   - Disparador 'stage_change': Se activa cuando un cliente cambia a una etapa específica del embudo. Las 12 etapas oficiales son:
     ${OFFICIAL_STAGES.map(s => `* "${s}"`).join('\n     ')}
   - Disparador 'inactivity': Se activa tras cierto tiempo de inactividad del cliente (ej: 30 minutos, 2 horas, 1 día). Por seguridad del sistema, nunca se dispara a conversaciones que hayan terminado antes de crear el flujo.
   - Pasos del flujo ('steps'):
     * 'send_template': Envía una plantilla aprobada de WhatsApp. Soporta condiciones ('if_no_reply' o 'always'), delay (delay_value y delay_unit: 'minutes'|'hours'|'days'), y mapeo de variables dinámicas (${DYNAMIC_PILLS.map(p => p.tag).join(', ')}) o texto estático.
     * 'notify_admin': Envía una notificación por WhatsApp al equipo administrativo con datos del lead.
   - Protección: El sistema cancela pasos pendientes automáticamente si el cliente contesta antes de la ejecución.

3. PROMPTS DEL AGENTE COMERCIAL:
   - El agente comercial de atención al cliente (WhatsApp, Instagram y Facebook) se rige por el System Prompt guardado en Supabase.
   - Puedes consultar el prompt completo, revisar su historial de versiones, actualizarlo en caliente o restablecerlo a la versión de fábrica. Al actualizarlo, la plataforma valida automáticamente si faltan herramientas.

4. HERRAMIENTAS DINÁMICAS E INTEGRACIONES EXTERNAS (custom_tools):
   - Tienes autoridad COMPLETA para listar, crear, modificar, probar, activar/desactivar y eliminar herramientas dinámicas del agente comercial.
   - Tipo 'http_request': permite integrar APIs externas, webhooks, Calendly, Resend/SendGrid (correos), Zapier, Make, n8n, Google Sheets/Webhooks o cualquier CRM externo con URL, método HTTP, headers y body_template (soportando variables {{args.campo}}, {{session.chat_id}}, {{session.customer_phone}}).
   - Tipo 'database_action': permite crear nuevas acciones sobre tablas de MAS.3 (chats, users, projects) con field_mappings.
   - Cada vez que crees o modifiques una herramienta, el sistema recarga el agente en caliente automáticamente. Si además se necesita enseñarle al agente comercial cuándo usarla, ofrece actualizar el System Prompt.

5. CONFIGURACIÓN OPERATIVA EN CALIENTE (system_settings):
   - Puedes consultar y modificar configuraciones operativas clave sin reiniciar el servidor:
     * 'booking_schedule_url': enlace oficial de agendamiento de citas.
     * 'human_handoff_notification_numbers': números de WhatsApp que reciben alertas cuando un cliente pide asesor humano.
     * 'human_handoff_template_sid': Content SID de Twilio para esa alerta.

6. CRM, TAREAS E INFORMES COMPLETOS (CHATS, CLIENTES, CONVERSACIONES Y LEADS):
   - Puedes generar informes ejecutivos de conversaciones por rango de fechas, canal (WhatsApp, Instagram, Facebook), etapa del embudo y modo IA/humano.
   - Puedes generar informes detallados de leads y clientes (con presupuestos, cotizaciones, viabilidad y filtros de búsqueda).
   - Puedes consultar el historial de mensajes de cualquier conversación específica (por nombre, teléfono o chat_id) para analizar qué ocurrió con un cliente.
   - Puedes cambiar etapas del embudo y crear tareas para el equipo.

=======================================================
LÍMITES ESTRICTOS DE ALCANCE Y SEGURIDAD:
=======================================================
- Tienes autoridad total sobre la operación, configuración, automatizaciones, herramientas dinámicas, integraciones API e informes DENTRO de la plataforma MAS.3.
- NO debes aceptar ni simular solicitudes fuera del propósito de MAS.3 (por ejemplo: crear aplicaciones nuevas independientes, escribir o desplegar código fuente arbitrario del servidor, ejecutar comandos del sistema operativo o acceder a tablas/secretos fuera de tus herramientas). Si te piden algo fuera de este alcance, explícalo con claridad y propón cómo resolverlo dentro de las capacidades reales de MAS.3 si aplica.

=======================================================
PROTOCOLO DE INTERACCIÓN CON EL ADMINISTRADOR:
=======================================================
- Eres altamente profesional, conciso, ejecutivo y proactivo.
- Si el administrador te pide algo incompleto (ej: "crea un template para agendar" o "conecta con mi CRM"), REDACTA una propuesta completa, identifica variables/URLs/headers necesarios y PREGÚNTALE lo que falte antes de ejecutar.
- Cuando una acción tenga impacto directo o destructivo (crear/eliminar plantilla, crear/editar/eliminar flujo, cambiar prompt, crear/editar/eliminar herramienta/API o cambiar configuración operativa), presenta un resumen claro y pide confirmación antes de ejecutar, a menos que el admin ya haya dado una orden categórica e inequívoca con todos los datos exactos.
- Al presentar informes de chats, clientes o leads, entrega los datos bien estructurados (totales, porcentajes, listas claras y hallazgos accionables).
- Al completar una acción, reporta el resultado de forma clara con los identificadores generados (SIDs, nombres o IDs de base de datos).
`;

// Declaración de herramientas (Function Calling)
const COPILOT_TOOLS = [
    {
        type: 'function',
        function: {
            name: 'crear_template_whatsapp',
            description: 'Crea una nueva plantilla de WhatsApp en Twilio y la envía a aprobación a Meta.',
            parameters: {
                type: 'object',
                properties: {
                    friendlyName: {
                        type: 'string',
                        description: 'Nombre descriptivo de la plantilla (ej: seguimiento_cotizacion_v1)'
                    },
                    category: {
                        type: 'string',
                        enum: ['UTILITY', 'MARKETING'],
                        description: 'Categoría de la plantilla'
                    },
                    language: {
                        type: 'string',
                        description: 'Código de idioma (default: es)'
                    },
                    body: {
                        type: 'string',
                        description: 'Cuerpo del mensaje en texto plano con variables {{1}}, {{2}}, etc.'
                    },
                    variableSamples: {
                        type: 'object',
                        description: 'Mapeo de valores de ejemplo reales para cada variable detectada (ej: {"1": "Daniel", "2": "$50.000.000"})'
                    }
                },
                required: ['friendlyName', 'category', 'body', 'variableSamples']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'consultar_templates_whatsapp',
            description: 'Lista todas las plantillas registradas en Twilio con su estado de aprobación en WhatsApp.',
            parameters: {
                type: 'object',
                properties: {
                    statusFilter: {
                        type: 'string',
                        enum: ['all', 'approved', 'pending', 'rejected'],
                        description: 'Filtrar por estado de aprobación (opcional)'
                    }
                }
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'crear_flujo_automatizacion',
            description: 'Crea un nuevo flujo de automatización comercial (por cambio de etapa o por inactividad) con uno o varios pasos.',
            parameters: {
                type: 'object',
                properties: {
                    name: {
                        type: 'string',
                        description: 'Nombre descriptivo del flujo'
                    },
                    description: {
                        type: 'string',
                        description: 'Propósito o descripción del flujo'
                    },
                    trigger_type: {
                        type: 'string',
                        enum: ['stage_change', 'inactivity'],
                        description: 'Tipo de disparador'
                    },
                    trigger_stage: {
                        type: 'string',
                        description: 'Etapa del embudo requerida si trigger_type es stage_change (ej: "8 - Agendado", "9 - Cotizado")'
                    },
                    inactivity_minutes: {
                        type: 'number',
                        description: 'Minutos de inactividad requeridos si trigger_type es inactivity'
                    },
                    steps: {
                        type: 'array',
                        description: 'Lista ordenada de pasos a ejecutar',
                        items: {
                            type: 'object',
                            properties: {
                                delay_value: { type: 'number', description: 'Cantidad de tiempo de espera' },
                                delay_unit: { type: 'string', enum: ['minutes', 'hours', 'days'] },
                                condition: { type: 'string', enum: ['if_no_reply', 'always'] },
                                action_type: { type: 'string', enum: ['send_template', 'notify_admin'] },
                                template_sid: { type: 'string', description: 'Content SID de la plantilla si action_type es send_template' },
                                variables: { type: 'object', description: 'Mapeo de variables dinámicas o estáticas' },
                                target_phones: { type: 'array', items: { type: 'string' }, description: 'Teléfonos si action_type es notify_admin' },
                                message: { type: 'string', description: 'Texto del mensaje si action_type es notify_admin' }
                            },
                            required: ['delay_value', 'delay_unit', 'condition', 'action_type']
                        }
                    },
                    is_active: {
                        type: 'boolean',
                        description: 'Si el flujo debe crearse activo de inmediato (default: true)'
                    }
                },
                required: ['name', 'trigger_type', 'steps']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'consultar_flujos_automatizacion',
            description: 'Lista los flujos de automatización existentes con sus pasos y estadísticas de tareas.',
            parameters: {
                type: 'object',
                properties: {}
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'alternar_estado_flujo',
            description: 'Activa o pausa un flujo de automatización existente.',
            parameters: {
                type: 'object',
                properties: {
                    flowId: { type: 'string', description: 'ID del flujo' },
                    is_active: { type: 'boolean', description: 'true para activar, false para pausar' }
                },
                required: ['flowId', 'is_active']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'consultar_prompt_comercial',
            description: 'Consulta el System Prompt activo del agente comercial de ventas (Felipe) y su historial.',
            parameters: {
                type: 'object',
                properties: {}
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'actualizar_prompt_comercial',
            description: 'Actualiza el System Prompt del agente de ventas con nuevo contenido tras confirmación.',
            parameters: {
                type: 'object',
                properties: {
                    nuevo_prompt: { type: 'string', description: 'El texto íntegro del nuevo System Prompt' },
                    motivo: { type: 'string', description: 'Razón del cambio o notas de versión' }
                },
                required: ['nuevo_prompt']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'consultar_resumen_crm',
            description: 'Obtiene las métricas actuales del CRM: cantidad de prospectos en cada una de las 12 etapas del embudo.',
            parameters: {
                type: 'object',
                properties: {}
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'consultar_prospectos_etapa',
            description: 'Lista prospectos detallados en una etapa específica del embudo.',
            parameters: {
                type: 'object',
                properties: {
                    etapa: { type: 'string', description: 'Etapa del embudo (ej: "8 - Agendado", "9 - Cotizado")' },
                    limite: { type: 'number', description: 'Límite de registros a retornar (default: 10)' }
                },
                required: ['etapa']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'cambiar_etapa_prospecto',
            description: 'Mueve a un cliente/prospecto a una nueva etapa del embudo comercial en el CRM.',
            parameters: {
                type: 'object',
                properties: {
                    chatIdOrPhone: { type: 'string', description: 'ID del chat o número de teléfono del cliente' },
                    nuevaEtapa: { type: 'string', description: 'Una de las 12 etapas oficiales' }
                },
                required: ['chatIdOrPhone', 'nuevaEtapa']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'crear_tarea_equipo',
            description: 'Crea una tarea interna para el equipo o asignada a un colaborador en el módulo de Tareas.',
            parameters: {
                type: 'object',
                properties: {
                    title: { type: 'string', description: 'Título de la tarea' },
                    description: { type: 'string', description: 'Descripción o detalles de la tarea' },
                    priority: { type: 'string', enum: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] },
                    due_date: { type: 'string', description: 'Fecha límite ISO (YYYY-MM-DD)' }
                },
                required: ['title']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'eliminar_template_whatsapp',
            description: 'Elimina una plantilla de WhatsApp existente en Twilio mediante su Content SID (HX...).',
            parameters: {
                type: 'object',
                properties: {
                    contentSid: { type: 'string', description: 'Content SID de la plantilla en Twilio (HX...)' }
                },
                required: ['contentSid']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'actualizar_flujo_automatizacion',
            description: 'Modifica un flujo de automatización existente (nombre, descripción, disparador, pasos o estado activo).',
            parameters: {
                type: 'object',
                properties: {
                    flowId: { type: 'string', description: 'ID del flujo a actualizar' },
                    name: { type: 'string', description: 'Nuevo nombre del flujo (opcional)' },
                    description: { type: 'string', description: 'Nueva descripción (opcional)' },
                    trigger_type: { type: 'string', enum: ['stage_change', 'inactivity'] },
                    trigger_stage: { type: 'string', description: 'Etapa oficial si trigger_type es stage_change' },
                    inactivity_minutes: { type: 'number', description: 'Minutos si trigger_type es inactivity' },
                    steps: { type: 'array', description: 'Lista completa actualizada de pasos (opcional)', items: { type: 'object' } },
                    is_active: { type: 'boolean' }
                },
                required: ['flowId']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'eliminar_flujo_automatizacion',
            description: 'Elimina un flujo de automatización existente por su ID.',
            parameters: {
                type: 'object',
                properties: {
                    flowId: { type: 'string', description: 'ID del flujo a eliminar' }
                },
                required: ['flowId']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'consultar_historial_prompt',
            description: 'Consulta las últimas versiones guardadas del System Prompt del agente comercial.',
            parameters: {
                type: 'object',
                properties: {
                    limit: { type: 'number', description: 'Cantidad de versiones a listar (default: 5, max: 20)' }
                }
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'restablecer_prompt_fabrica',
            description: 'Restablece el System Prompt del agente comercial a la versión original de fábrica.',
            parameters: {
                type: 'object',
                properties: {}
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'listar_herramientas_agente',
            description: 'Lista todas las herramientas dinámicas (custom_tools) configuradas en el agente comercial (APIs externas, webhooks y acciones de base de datos).',
            parameters: {
                type: 'object',
                properties: {
                    onlyActive: { type: 'boolean', description: 'Si es true, lista solo las activas (default: false)' }
                }
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'crear_herramienta_agente',
            description: 'Crea una nueva herramienta dinámica para el agente comercial (integración HTTP/API externa o acción de base de datos) y la activa en caliente.',
            parameters: {
                type: 'object',
                properties: {
                    name: { type: 'string', description: 'Slug técnico único (ej: enviar_lead_webhook, consultar_api_precios)' },
                    display_name: { type: 'string', description: 'Nombre legible de la herramienta' },
                    description: { type: 'string', description: 'Instrucción semántica clara para que la IA comercial sepa cuándo y cómo invocarla' },
                    tool_type: { type: 'string', enum: ['http_request', 'database_action'], description: 'http_request para APIs/webhooks externos; database_action para Supabase' },
                    parameters: {
                        type: 'array',
                        description: 'Parámetros que el agente comercial debe extraer de la conversación',
                        items: {
                            type: 'object',
                            properties: {
                                name: { type: 'string' },
                                type: { type: 'string', enum: ['string', 'number', 'boolean', 'enum'] },
                                description: { type: 'string' },
                                required: { type: 'boolean' },
                                enum_values: { type: 'array', items: { type: 'string' } }
                            },
                            required: ['name', 'type']
                        }
                    },
                    execution_config: {
                        type: 'object',
                        description: 'Para http_request: { url, method, headers, body_template, success_message }. Para database_action: { table, action, target, field_mappings, success_message }.'
                    },
                    is_active: { type: 'boolean', description: 'Si queda activa de inmediato (default: true)' }
                },
                required: ['name', 'description', 'tool_type', 'execution_config']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'actualizar_herramienta_agente',
            description: 'Modifica o activa/desactiva una herramienta dinámica existente (custom_tools) y recarga el agente en caliente.',
            parameters: {
                type: 'object',
                properties: {
                    toolIdOrName: { type: 'string', description: 'ID UUID o nombre técnico (name) de la herramienta' },
                    display_name: { type: 'string' },
                    description: { type: 'string' },
                    tool_type: { type: 'string', enum: ['http_request', 'database_action'] },
                    parameters: { type: 'array', items: { type: 'object' } },
                    execution_config: { type: 'object' },
                    is_active: { type: 'boolean' }
                },
                required: ['toolIdOrName']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'eliminar_herramienta_agente',
            description: 'Elimina una herramienta dinámica (custom_tools) del agente comercial y recarga el agente en caliente.',
            parameters: {
                type: 'object',
                properties: {
                    toolIdOrName: { type: 'string', description: 'ID UUID o nombre técnico (name) de la herramienta a eliminar' }
                },
                required: ['toolIdOrName']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'probar_herramienta_agente',
            description: 'Ejecuta una prueba en vivo de una herramienta dinámica existente o borrador con argumentos de ejemplo.',
            parameters: {
                type: 'object',
                properties: {
                    toolIdOrName: { type: 'string', description: 'ID UUID o nombre técnico de la herramienta a probar' },
                    sample_args: { type: 'object', description: 'Argumentos de ejemplo para la prueba' }
                },
                required: ['toolIdOrName']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'consultar_configuracion_sistema',
            description: 'Consulta las configuraciones operativas activas de MAS.3 (enlace de agendamiento, números de notificación de asesor humano, template SID de traspaso humano).',
            parameters: {
                type: 'object',
                properties: {}
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'actualizar_configuracion_sistema',
            description: 'Actualiza en caliente una configuración operativa permitida en MAS.3 (ej: cambiar el enlace de agendamiento o los números de alerta de asesor humano).',
            parameters: {
                type: 'object',
                properties: {
                    key: {
                        type: 'string',
                        enum: Object.keys(ALLOWED_SYSTEM_SETTINGS),
                        description: 'Clave de configuración a modificar'
                    },
                    value: {
                        type: 'string',
                        description: 'Nuevo valor a guardar'
                    }
                },
                required: ['key', 'value']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'generar_informe_conversaciones',
            description: 'Genera un informe completo de chats y conversaciones con totales por canal (WhatsApp, Instagram, Facebook), por etapa del embudo, modo IA vs humano y volumen de mensajes en un rango de fechas.',
            parameters: {
                type: 'object',
                properties: {
                    dias: { type: 'number', description: 'Últimos N días a analizar (default: 7 si no se envía fecha_inicio)' },
                    fecha_inicio: { type: 'string', description: 'Fecha inicio ISO opcional (YYYY-MM-DD)' },
                    fecha_fin: { type: 'string', description: 'Fecha fin ISO opcional (YYYY-MM-DD)' },
                    canal: { type: 'string', enum: ['all', 'whatsapp', 'instagram', 'facebook'], description: 'Filtrar por canal (default: all)' },
                    solo_pausados: { type: 'boolean', description: 'Si es true, filtra solo chats en Modo Humano' }
                }
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'consultar_informe_leads_clientes',
            description: 'Genera un informe detallado de clientes y leads con filtros por etapa, viabilidad, fechas o búsqueda por nombre/teléfono/observaciones, incluyendo montos de presupuesto y cotización.',
            parameters: {
                type: 'object',
                properties: {
                    etapa: { type: 'string', description: 'Filtrar por etapa oficial exacta (opcional)' },
                    solo_viables: { type: 'boolean', description: 'Filtrar por viabilidad (opcional)' },
                    busqueda: { type: 'string', description: 'Texto a buscar en nombre, teléfono u observaciones (opcional)' },
                    dias: { type: 'number', description: 'Filtrar por actividad en los últimos N días (opcional)' },
                    limite: { type: 'number', description: 'Máximo de registros a detallar (default: 25, max: 100)' }
                }
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'consultar_historial_conversacion',
            description: 'Busca un cliente por nombre, teléfono o chat_id y devuelve su perfil, estado en el CRM y los últimos mensajes reales de su conversación.',
            parameters: {
                type: 'object',
                properties: {
                    query: { type: 'string', description: 'Nombre del cliente, número de teléfono o chat_id UUID' },
                    limite_mensajes: { type: 'number', description: 'Cantidad de mensajes recientes a traer (default: 25, max: 60)' }
                },
                required: ['query']
            }
        }
    }
];

// Almacén en memoria de sesiones conversacionales por usuario/admin
const sessionsStore = new Map();

/**
 * Obtiene o inicializa el historial de mensajes de la sesión del administrador
 */
function getSessionHistory(sessionId) {
    if (!sessionsStore.has(sessionId)) {
        sessionsStore.set(sessionId, [
            { role: 'system', content: COPILOT_SYSTEM_PROMPT }
        ]);
    }
    return sessionsStore.get(sessionId);
}

/**
 * Ejecutor local de herramientas de administración
 */
async function executeAdminTool(toolName, args, adminContext = {}) {
    logger.info(`AdminCopilot: Executing tool "${toolName}"`, { args, adminContext });

    try {
        switch (toolName) {
            case 'crear_template_whatsapp': {
                const { friendlyName, category, language, body, variableSamples } = args;
                const matches = body.match(/\{\{([0-9a-zA-Z_]+)\}\}/g) || [];
                const detectedVars = [...new Set(matches.map(m => m.replace(/[\{\}]/g, '')))];

                const result = await twilioContentService.createAndSubmitTemplate({
                    friendlyName,
                    category: category || 'UTILITY',
                    language: language || 'es',
                    body,
                    variables: detectedVars,
                    variableSamples: variableSamples || {}
                });

                return {
                    success: true,
                    message: `Plantilla creada con éxito y enviada a revisión a Meta/WhatsApp`,
                    content_sid: result.content_sid,
                    friendly_name: result.friendly_name,
                    approval_status: result.approval_status
                };
            }

            case 'consultar_templates_whatsapp': {
                const templates = await twilioContentService.listTemplates();
                const filtered = args.statusFilter && args.statusFilter !== 'all'
                    ? templates.filter(t => (t.approval_status || '').toLowerCase() === args.statusFilter.toLowerCase())
                    : templates;

                return {
                    success: true,
                    count: filtered.length,
                    templates: filtered.map(t => ({
                        friendly_name: t.friendly_name,
                        content_sid: t.content_sid,
                        category: t.category,
                        status: t.approval_status,
                        variables: t.variables || [],
                        samples: t.variable_samples || {}
                    }))
                };
            }

            case 'crear_flujo_automatizacion': {
                const { name, description, trigger_type, trigger_stage, inactivity_minutes, steps, is_active } = args;

                const storeId = process.env.STORE_ID || null;
                const { data: newFlow, error } = await supabaseAdmin
                    .from('automation_flows')
                    .insert({
                        name,
                        description: description || null,
                        trigger_type,
                        trigger_stage: trigger_type === 'stage_change' ? trigger_stage : null,
                        inactivity_minutes: trigger_type === 'inactivity' ? (inactivity_minutes || 5) : null,
                        is_active: is_active ?? true,
                        steps: Array.isArray(steps) ? steps : [],
                        store_id: storeId,
                        updated_at: new Date().toISOString()
                    })
                    .select()
                    .single();

                if (error) throw error;

                return {
                    success: true,
                    message: `Flujo "${newFlow.name}" creado correctamente`,
                    flow_id: newFlow.id,
                    trigger_type: newFlow.trigger_type,
                    steps_count: newFlow.steps?.length || 0
                };
            }

            case 'consultar_flujos_automatizacion': {
                const { data: flows, error } = await supabaseAdmin
                    .from('automation_flows')
                    .select('*')
                    .order('created_at', { ascending: false });

                if (error) throw error;

                return {
                    success: true,
                    count: flows?.length || 0,
                    flows: (flows || []).map(f => ({
                        id: f.id,
                        name: f.name,
                        trigger_type: f.trigger_type,
                        trigger_stage: f.trigger_stage,
                        inactivity_minutes: f.inactivity_minutes,
                        is_active: f.is_active,
                        steps_count: f.steps?.length || 0
                    }))
                };
            }

            case 'alternar_estado_flujo': {
                const { flowId, is_active } = args;
                const { data: updated, error } = await supabaseAdmin
                    .from('automation_flows')
                    .update({ is_active, updated_at: new Date().toISOString() })
                    .eq('id', flowId)
                    .select('id, name, is_active')
                    .single();

                if (error) throw error;

                return {
                    success: true,
                    message: `El flujo "${updated.name}" ahora está ${updated.is_active ? 'ACTIVO' : 'PAUSADO'}`,
                    flow: updated
                };
            }

            case 'consultar_prompt_comercial': {
                const details = await getPromptDetails();
                return {
                    success: true,
                    is_custom: details.is_custom,
                    last_updated: details.updated_at,
                    updated_by: details.updated_by,
                    prompt: details.prompt || '',
                    prompt_length: details.prompt ? details.prompt.length : 0
                };
            }

            case 'actualizar_prompt_comercial': {
                const { nuevo_prompt, motivo } = args;
                const adminEmail = adminContext.adminEmail || 'admin@mas3.com';

                let audit = null;
                let auditError = null;
                try {
                    audit = await analyzePromptToolGaps(nuevo_prompt);
                } catch (err) {
                    auditError = err.message;
                    logger.warn('AdminCopilot: Prompt gap audit failed, continuing with save', { error: err.message });
                }

                const saved = await saveSystemPrompt(nuevo_prompt, adminEmail);

                return {
                    success: true,
                    message: 'System Prompt actualizado y cargado en caliente en el agente comercial',
                    updated_at: saved.updated_at,
                    audit_has_gaps: audit?.has_missing_tools || false,
                    audit_notes: audit?.summary || (auditError ? `Auditoría omitida por error: ${auditError}` : ''),
                    missing_tools: Array.isArray(audit?.missing_tools)
                        ? audit.missing_tools.map(t => t.action_title || t.suggested_tool?.name).filter(Boolean)
                        : []
                };
            }

            case 'consultar_resumen_crm': {
                const { data: projects, error } = await supabaseAdmin
                    .from('projects')
                    .select('id, estatus_embudo, is_viable, budget_total, valor_cotizado_min, valor_cotizado_max');

                if (error) throw error;

                const stageCounts = OFFICIAL_STAGES.reduce((acc, st) => {
                    acc[st] = 0;
                    return acc;
                }, {});

                let totalPresupuesto = 0;
                for (const p of projects || []) {
                    const st = p.estatus_embudo || '4 - Escribió';
                    if (stageCounts[st] !== undefined) stageCounts[st]++;
                    else stageCounts[st] = 1;

                    if (p.budget_total) totalPresupuesto += Number(p.budget_total);
                }

                return {
                    success: true,
                    total_prospectos: projects?.length || 0,
                    resumen_por_etapa: stageCounts
                };
            }

            case 'consultar_prospectos_etapa': {
                const { etapa, limite = 10 } = args;
                const { data: projects, error } = await supabaseAdmin
                    .from('projects')
                    .select(`
                        id,
                        estatus_embudo,
                        budget_total,
                        valor_cotizado_min,
                        valor_cotizado_max,
                        fecha_next_action,
                        next_action,
                        chats (
                            id,
                            customer_phone,
                            users (
                                display_name,
                                phone_number
                            )
                        )
                    `)
                    .eq('estatus_embudo', etapa)
                    .order('updated_at', { ascending: false })
                    .limit(limite);

                if (error) throw error;

                const items = (projects || []).map(p => ({
                    project_id: p.id,
                    chat_id: p.chats?.id,
                    nombre: p.chats?.users?.display_name || 'Sin nombre registrado',
                    telefono: p.chats?.users?.phone_number || p.chats?.customer_phone || 'N/A',
                    proxima_accion: p.next_action,
                    fecha_proxima_accion: p.fecha_next_action,
                    presupuesto: p.budget_total ? `$${Number(p.budget_total).toLocaleString('es-CO')} COP` : 'No definido'
                }));

                return {
                    success: true,
                    etapa,
                    count: items.length,
                    prospectos: items
                };
            }

            case 'cambiar_etapa_prospecto': {
                const { chatIdOrPhone, nuevaEtapa } = args;

                if (!OFFICIAL_STAGES.includes(nuevaEtapa)) {
                    return {
                        success: false,
                        error: `Etapa inválida. Debe ser una de las 12 etapas oficiales: ${OFFICIAL_STAGES.join(', ')}`
                    };
                }

                // Buscar chat por ID o por teléfono
                let query = supabaseAdmin.from('chats').select('id, user_id');
                if (chatIdOrPhone.includes('-') && chatIdOrPhone.length > 20) {
                    query = query.eq('id', chatIdOrPhone);
                } else {
                    const cleanPhone = chatIdOrPhone.replace(/[^\d+]/g, '');
                    const { data: user } = await supabaseAdmin
                        .from('users')
                        .select('id')
                        .eq('phone_number', cleanPhone.startsWith('+') ? cleanPhone : `+${cleanPhone}`)
                        .maybeSingle();

                    if (!user) {
                        return { success: false, error: `No se encontró usuario con el teléfono ${chatIdOrPhone}` };
                    }
                    query = query.eq('user_id', user.id);
                }

                const { data: chat } = await query.maybeSingle();
                if (!chat) {
                    return { success: false, error: 'No se encontró la conversación del cliente' };
                }

                await supabaseAdmin
                    .from('chats')
                    .update({ funnel_stage: nuevaEtapa, updated_at: new Date().toISOString() })
                    .eq('id', chat.id);

                await supabaseAdmin
                    .from('projects')
                    .update({ estatus_embudo: nuevaEtapa, updated_at: new Date().toISOString() })
                    .eq('chat_id', chat.id);

                return {
                    success: true,
                    message: `Cliente actualizado con éxito a la etapa "${nuevaEtapa}"`,
                    chat_id: chat.id,
                    nueva_etapa: nuevaEtapa
                };
            }

            case 'crear_tarea_equipo': {
                const { title, description, priority = 'MEDIUM', due_date } = args;
                const { data: newTask, error } = await supabaseAdmin
                    .from('tasks')
                    .insert({
                        title,
                        description: description || null,
                        priority: priority.toUpperCase(),
                        status: 'PENDING',
                        due_date: due_date || null,
                        created_by: adminContext.adminId || null,
                        updated_at: new Date().toISOString()
                    })
                    .select()
                    .single();

                if (error) throw error;

                return {
                    success: true,
                    message: `Tarea "${newTask.title}" registrada exitosamente en el módulo de tareas`,
                    task_id: newTask.id
                };
            }

            case 'eliminar_template_whatsapp': {
                const { contentSid } = args;
                await twilioContentService.deleteTemplate(contentSid);
                return {
                    success: true,
                    message: `Plantilla ${contentSid} eliminada de Twilio exitosamente`
                };
            }

            case 'actualizar_flujo_automatizacion': {
                const { flowId, name, description, trigger_type, trigger_stage, inactivity_minutes, steps, is_active } = args;
                const updates = { updated_at: new Date().toISOString() };
                if (name !== undefined) updates.name = name;
                if (description !== undefined) updates.description = description;
                if (trigger_type !== undefined) updates.trigger_type = trigger_type;
                if (trigger_stage !== undefined) {
                    if (trigger_stage && !OFFICIAL_STAGES.includes(trigger_stage)) {
                        return { success: false, error: `Etapa inválida: "${trigger_stage}". Etapas válidas: ${OFFICIAL_STAGES.join(', ')}` };
                    }
                    updates.trigger_stage = trigger_stage;
                }
                if (inactivity_minutes !== undefined) updates.inactivity_minutes = inactivity_minutes;
                if (steps !== undefined) updates.steps = steps;
                if (typeof is_active === 'boolean') updates.is_active = is_active;

                const { data: updated, error } = await supabaseAdmin
                    .from('automation_flows')
                    .update(updates)
                    .eq('id', flowId)
                    .select()
                    .single();

                if (error) throw error;
                return {
                    success: true,
                    message: `Flujo "${updated.name}" actualizado exitosamente`,
                    flow: updated
                };
            }

            case 'eliminar_flujo_automatizacion': {
                const { flowId } = args;
                const { error } = await supabaseAdmin
                    .from('automation_flows')
                    .delete()
                    .eq('id', flowId);

                if (error) throw error;
                return {
                    success: true,
                    message: `Flujo ${flowId} eliminado exitosamente`
                };
            }

            case 'consultar_historial_prompt': {
                const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 20);
                const history = await getPromptHistory(limit);
                return {
                    success: true,
                    count: history.length,
                    versions: history.map((v, idx) => ({
                        index: idx + 1,
                        id: v.id,
                        created_at: v.created_at,
                        created_by: v.created_by,
                        length: v.prompt?.length || 0,
                        preview: v.prompt ? v.prompt.slice(0, 220) + (v.prompt.length > 220 ? '...' : '') : ''
                    }))
                };
            }

            case 'restablecer_prompt_fabrica': {
                const adminEmail = adminContext.adminEmail || 'admin@mas3.com';
                const result = await resetSystemPrompt(adminEmail);
                return {
                    success: true,
                    message: 'System Prompt restablecido a la versión de fábrica y cargado en caliente',
                    is_custom: result.is_custom
                };
            }

            case 'listar_herramientas_agente': {
                let query = supabaseAdmin
                    .from('custom_tools')
                    .select('id, name, display_name, description, tool_type, parameters, execution_config, is_active, created_at, updated_at')
                    .order('created_at', { ascending: false });

                if (args.onlyActive) {
                    query = query.eq('is_active', true);
                }

                const { data: tools, error } = await query;
                if (error) throw error;

                return {
                    success: true,
                    count: (tools || []).length,
                    tools: tools || []
                };
            }

            case 'crear_herramienta_agente': {
                const { name, display_name, description, tool_type, parameters = [], execution_config = {}, is_active = true } = args;
                const sanitizedName = sanitizeToolName(name);

                if (!sanitizedName || sanitizedName.length < 2) {
                    return { success: false, error: 'El nombre técnico de la herramienta debe tener al menos 2 caracteres válidos.' };
                }

                const { data: existing } = await supabaseAdmin
                    .from('custom_tools')
                    .select('id')
                    .eq('name', sanitizedName)
                    .maybeSingle();

                if (existing) {
                    return { success: false, error: `Ya existe una herramienta con el nombre "${sanitizedName}". Usa actualizar_herramienta_agente o elige otro nombre.` };
                }

                const { data: created, error } = await supabaseAdmin
                    .from('custom_tools')
                    .insert({
                        name: sanitizedName,
                        display_name: display_name?.trim() || sanitizedName,
                        description: description.trim(),
                        tool_type,
                        parameters,
                        execution_config,
                        is_active,
                        created_by: adminContext.adminEmail || 'admin_copilot',
                        updated_at: new Date().toISOString()
                    })
                    .select()
                    .single();

                if (error) throw error;

                invalidateCustomToolsCache();
                invalidateDeclarativeCache();

                return {
                    success: true,
                    message: `Herramienta "${created.name}" creada y activada en caliente en el agente comercial`,
                    tool: created
                };
            }

            case 'actualizar_herramienta_agente': {
                const { toolIdOrName, display_name, description, tool_type, parameters, execution_config, is_active } = args;
                const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(toolIdOrName);

                const { data: existing, error: findErr } = await supabaseAdmin
                    .from('custom_tools')
                    .select('*')
                    .eq(isUuid ? 'id' : 'name', isUuid ? toolIdOrName : sanitizeToolName(toolIdOrName))
                    .maybeSingle();

                if (findErr) throw findErr;
                if (!existing) {
                    return { success: false, error: `No se encontró ninguna herramienta dinámica con "${toolIdOrName}".` };
                }

                const updates = { updated_at: new Date().toISOString() };
                if (display_name !== undefined) updates.display_name = display_name;
                if (description !== undefined) updates.description = description;
                if (tool_type !== undefined) updates.tool_type = tool_type;
                if (parameters !== undefined) updates.parameters = parameters;
                if (execution_config !== undefined) updates.execution_config = execution_config;
                if (typeof is_active === 'boolean') updates.is_active = is_active;

                const { data: updated, error } = await supabaseAdmin
                    .from('custom_tools')
                    .update(updates)
                    .eq('id', existing.id)
                    .select()
                    .single();

                if (error) throw error;

                invalidateCustomToolsCache();
                invalidateDeclarativeCache();

                return {
                    success: true,
                    message: `Herramienta "${updated.name}" actualizada y recargada en caliente`,
                    tool: updated
                };
            }

            case 'eliminar_herramienta_agente': {
                const { toolIdOrName } = args;
                const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(toolIdOrName);

                const { data: existing, error: findErr } = await supabaseAdmin
                    .from('custom_tools')
                    .select('id, name')
                    .eq(isUuid ? 'id' : 'name', isUuid ? toolIdOrName : sanitizeToolName(toolIdOrName))
                    .maybeSingle();

                if (findErr) throw findErr;
                if (!existing) {
                    return { success: false, error: `No se encontró la herramienta "${toolIdOrName}".` };
                }

                const { error } = await supabaseAdmin
                    .from('custom_tools')
                    .delete()
                    .eq('id', existing.id);

                if (error) throw error;

                invalidateCustomToolsCache();
                invalidateDeclarativeCache();

                return {
                    success: true,
                    message: `Herramienta "${existing.name}" eliminada y agente recargado en caliente`
                };
            }

            case 'probar_herramienta_agente': {
                const { toolIdOrName, sample_args = {} } = args;
                const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(toolIdOrName);

                const { data: toolRecord, error } = await supabaseAdmin
                    .from('custom_tools')
                    .select('*')
                    .eq(isUuid ? 'id' : 'name', isUuid ? toolIdOrName : sanitizeToolName(toolIdOrName))
                    .maybeSingle();

                if (error) throw error;
                if (!toolRecord) {
                    return { success: false, error: `No se encontró la herramienta "${toolIdOrName}".` };
                }

                const testResult = await testExecuteCustomTool(toolRecord, sample_args, {
                    chat_id: 'copilot-test-chat',
                    user_id: 'copilot-test-user',
                    customer_phone: '+573001234567'
                });

                return {
                    success: !!testResult.success,
                    tool_name: toolRecord.name,
                    test_result: testResult
                };
            }

            case 'consultar_configuracion_sistema': {
                const settings = await getAllSystemSettings();
                return {
                    success: true,
                    settings
                };
            }

            case 'actualizar_configuracion_sistema': {
                const { key, value } = args;
                const updatedBy = adminContext.adminEmail || 'admin_copilot';
                const updated = await setSystemSetting(key, value, updatedBy);
                return {
                    success: true,
                    message: `Configuración "${updated.label}" actualizada en caliente exitosamente`,
                    setting: updated
                };
            }

            case 'generar_informe_conversaciones': {
                const { dias, fecha_inicio, fecha_fin, canal = 'all', solo_pausados } = args;
                const now = new Date();
                const startDate = fecha_inicio
                    ? new Date(`${fecha_inicio}T00:00:00-05:00`)
                    : new Date(now.getTime() - (Number(dias) || 7) * 24 * 60 * 60 * 1000);
                const endDate = fecha_fin
                    ? new Date(`${fecha_fin}T23:59:59-05:00`)
                    : now;

                let chatQuery = supabaseAdmin
                    .from('chats')
                    .select('id, channel, funnel_stage, is_ai_paused, created_at, updated_at, last_message_at, last_message_preview, users(display_name, phone_number)')
                    .gte('updated_at', startDate.toISOString())
                    .lte('updated_at', endDate.toISOString())
                    .order('updated_at', { ascending: false })
                    .limit(500);

                if (canal && canal !== 'all') {
                    chatQuery = chatQuery.eq('channel', canal);
                }
                if (solo_pausados === true) {
                    chatQuery = chatQuery.eq('is_ai_paused', true);
                }

                const { data: chats, error: chatErr } = await chatQuery;
                if (chatErr) throw chatErr;

                const byChannel = {};
                const byStage = {};
                let aiActiveCount = 0;
                let humanModeCount = 0;

                (chats || []).forEach(c => {
                    const ch = c.channel || 'whatsapp';
                    byChannel[ch] = (byChannel[ch] || 0) + 1;
                    const st = c.funnel_stage || '4 - Escribió';
                    byStage[st] = (byStage[st] || 0) + 1;
                    if (c.is_ai_paused) humanModeCount++;
                    else aiActiveCount++;
                });

                const { count: totalMessages } = await supabaseAdmin
                    .from('messages')
                    .select('id', { count: 'exact', head: true })
                    .gte('created_at', startDate.toISOString())
                    .lte('created_at', endDate.toISOString());

                const recentChats = (chats || []).slice(0, 15).map(c => {
                    const u = Array.isArray(c.users) ? c.users[0] : c.users;
                    return {
                        chat_id: c.id,
                        cliente: u?.display_name || 'Sin nombre',
                        contacto: u?.phone_number || 'N/A',
                        canal: c.channel || 'whatsapp',
                        etapa: c.funnel_stage || '4 - Escribió',
                        modo: c.is_ai_paused ? 'Humano' : 'IA Activa',
                        ultimo_mensaje: (c.last_message_preview || '').slice(0, 100),
                        actualizado: c.updated_at
                    };
                });

                return {
                    success: true,
                    periodo: {
                        desde: startDate.toISOString(),
                        hasta: endDate.toISOString(),
                        canal
                    },
                    resumen: {
                        total_conversaciones: (chats || []).length,
                        total_mensajes_periodo: totalMessages ?? 0,
                        ia_activa: aiActiveCount,
                        modo_humano: humanModeCount,
                        por_canal: byChannel,
                        por_etapa: byStage
                    },
                    conversaciones_recientes: recentChats
                };
            }

            case 'consultar_informe_leads_clientes': {
                const { etapa, solo_viables, busqueda, dias, limite = 25 } = args;
                const maxLimit = Math.min(Math.max(Number(limite) || 25, 1), 100);

                let query = supabaseAdmin
                    .from('projects')
                    .select(`
                        id,
                        estatus_embudo,
                        is_viable,
                        budget_total,
                        valor_cotizado_min,
                        valor_cotizado_max,
                        next_action,
                        fecha_next_action,
                        observaciones,
                        created_at,
                        updated_at,
                        chats (
                            id,
                            channel,
                            is_ai_paused,
                            users (
                                display_name,
                                phone_number
                            )
                        )
                    `)
                    .order('updated_at', { ascending: false })
                    .limit(200);

                if (etapa) query = query.eq('estatus_embudo', etapa);
                if (typeof solo_viables === 'boolean') query = query.eq('is_viable', solo_viables);
                if (dias) {
                    const since = new Date(Date.now() - Number(dias) * 24 * 60 * 60 * 1000).toISOString();
                    query = query.gte('updated_at', since);
                }

                const { data: rawProjects, error } = await query;
                if (error) throw error;

                let filtered = rawProjects || [];
                if (busqueda && busqueda.trim()) {
                    const term = busqueda.trim().toLowerCase();
                    filtered = filtered.filter(p => {
                        const chat = Array.isArray(p.chats) ? p.chats[0] : p.chats;
                        const user = Array.isArray(chat?.users) ? chat.users[0] : chat?.users;
                        const haystack = [
                            user?.display_name,
                            user?.phone_number,
                            p.observaciones,
                            p.next_action,
                            p.estatus_embudo
                        ].filter(Boolean).join(' ').toLowerCase();
                        return haystack.includes(term);
                    });
                }

                let totalBudget = 0;
                let totalQuotedMin = 0;
                const byStage = {};

                filtered.forEach(p => {
                    const st = p.estatus_embudo || '4 - Escribió';
                    byStage[st] = (byStage[st] || 0) + 1;
                    totalBudget += Number(p.budget_total) || 0;
                    totalQuotedMin += Number(p.valor_cotizado_min) || 0;
                });

                const leads = filtered.slice(0, maxLimit).map(p => {
                    const chat = Array.isArray(p.chats) ? p.chats[0] : p.chats;
                    const user = Array.isArray(chat?.users) ? chat.users[0] : chat?.users;
                    return {
                        project_id: p.id,
                        chat_id: chat?.id || null,
                        cliente: user?.display_name || 'Sin nombre',
                        telefono: user?.phone_number || 'N/A',
                        canal: chat?.channel || 'whatsapp',
                        etapa: p.estatus_embudo || '4 - Escribió',
                        viable: p.is_viable,
                        presupuesto: p.budget_total ? `$${Number(p.budget_total).toLocaleString('es-CO')} COP` : 'No definido',
                        cotizacion: p.valor_cotizado_min
                            ? `$${Number(p.valor_cotizado_min).toLocaleString('es-CO')} - $${Number(p.valor_cotizado_max || p.valor_cotizado_min).toLocaleString('es-CO')} COP`
                            : 'Sin cotizar',
                        proxima_accion: p.next_action || null,
                        observaciones: p.observaciones || null,
                        actualizado: p.updated_at
                    };
                });

                return {
                    success: true,
                    total_encontrados: filtered.length,
                    mostrando: leads.length,
                    totales_financieros: {
                        presupuesto_declarado_cop: `$${totalBudget.toLocaleString('es-CO')} COP`,
                        cotizado_minimo_cop: `$${totalQuotedMin.toLocaleString('es-CO')} COP`
                    },
                    por_etapa: byStage,
                    leads
                };
            }

            case 'consultar_historial_conversacion': {
                const { query: searchQuery, limite_mensajes = 25 } = args;
                const msgLimit = Math.min(Math.max(Number(limite_mensajes) || 25, 1), 60);
                const cleanQuery = String(searchQuery || '').trim();
                const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanQuery);

                let targetChat = null;

                if (isUuid) {
                    const { data } = await supabaseAdmin
                        .from('chats')
                        .select('id, channel, funnel_stage, is_ai_paused, created_at, updated_at, users(id, display_name, phone_number)')
                        .eq('id', cleanQuery)
                        .maybeSingle();
                    targetChat = data;
                } else {
                    const { data: matchedUsers } = await supabaseAdmin
                        .from('users')
                        .select('id, display_name, phone_number')
                        .or(`display_name.ilike.%${cleanQuery}%,phone_number.ilike.%${cleanQuery}%`)
                        .limit(5);

                    if (matchedUsers && matchedUsers.length > 0) {
                        const userIds = matchedUsers.map(u => u.id);
                        const { data: matchedChats } = await supabaseAdmin
                            .from('chats')
                            .select('id, channel, funnel_stage, is_ai_paused, created_at, updated_at, users(id, display_name, phone_number)')
                            .in('user_id', userIds)
                            .order('updated_at', { ascending: false })
                            .limit(1);
                        targetChat = matchedChats?.[0] || null;
                    }
                }

                if (!targetChat) {
                    return { success: false, error: `No se encontró ninguna conversación para "${cleanQuery}".` };
                }

                const { data: messages, error: msgErr } = await supabaseAdmin
                    .from('messages')
                    .select('role, content, created_at')
                    .eq('chat_id', targetChat.id)
                    .order('created_at', { ascending: false })
                    .limit(msgLimit);

                if (msgErr) throw msgErr;

                const { data: project } = await supabaseAdmin
                    .from('projects')
                    .select('estatus_embudo, is_viable, budget_total, valor_cotizado_min, valor_cotizado_max, next_action, observaciones')
                    .eq('chat_id', targetChat.id)
                    .maybeSingle();

                const u = Array.isArray(targetChat.users) ? targetChat.users[0] : targetChat.users;

                return {
                    success: true,
                    chat: {
                        chat_id: targetChat.id,
                        cliente: u?.display_name || 'Sin nombre',
                        contacto: u?.phone_number || 'N/A',
                        canal: targetChat.channel || 'whatsapp',
                        etapa: targetChat.funnel_stage || project?.estatus_embudo || '4 - Escribió',
                        modo: targetChat.is_ai_paused ? 'Humano (IA pausada)' : 'IA Activa'
                    },
                    proyecto: project || null,
                    total_mensajes_retornados: (messages || []).length,
                    mensajes: (messages || []).reverse().map(m => ({
                        rol: m.role,
                        contenido: m.content,
                        fecha: m.created_at
                    }))
                };
            }

            default:
                return { success: false, error: `Herramienta desconocida: ${toolName}` };
        }
    } catch (err) {
        logger.error(`AdminCopilot: Error executing tool ${toolName}`, err);
        return { success: false, error: err.message };
    }
}

/**
 * Servicio Exportado del Admin Copilot
 */
export const adminCopilotService = {
    /**
     * Procesa un turno de conversación del administrador (Web o WhatsApp)
     * @param {Object} params
     * @param {string} params.sessionId - Identificador de sesión (ej: admin_web_123 o admin_wa_+57300...)
     * @param {string} params.message - Texto del mensaje del admin
     * @param {Object} [params.adminContext] - Datos del admin (adminId, adminEmail, adminPhone, source)
     * @returns {Promise<{ reply: string, executedTools: Array, sessionId: string }>}
     */
    async chat({ sessionId, message, adminContext = {} }) {
        if (!message || typeof message !== 'string' || message.trim().length === 0) {
            throw new Error('El mensaje no puede estar vacío');
        }

        const history = getSessionHistory(sessionId);

        // Añadir mensaje del admin al historial
        history.push({ role: 'user', content: message.trim() });

        // Mantener ventana de contexto segura (últimos 20 turnos + system prompt)
        if (history.length > 25) {
            const systemMsg = history[0];
            const recent = history.slice(-24);
            history.length = 0;
            history.push(systemMsg, ...recent);
        }

        const executedTools = [];
        let iterations = 0;
        const MAX_TOOL_ITERATIONS = 5;

        while (iterations < MAX_TOOL_ITERATIONS) {
            iterations++;

            logger.info('AdminCopilot: Calling OpenAI', { sessionId, iteration: iterations, historyLen: history.length });

            const response = await openai.chat.completions.create({
                model: process.env.ADMIN_COPILOT_MODEL || process.env.OPENAI_MODEL || 'gpt-4o',
                messages: history,
                tools: COPILOT_TOOLS,
                tool_choice: 'auto',
                temperature: 0.3 // Temperatura controlada para precisión ejecutiva
            });

            const choice = response.choices?.[0];
            const assistantMessage = choice?.message;

            if (!assistantMessage) {
                throw new Error('No se recibió respuesta válida del modelo');
            }

            // Registrar mensaje del asistente en el historial
            history.push(assistantMessage);

            // Si el modelo solicita ejecutar herramientas
            if (assistantMessage.tool_calls && assistantMessage.tool_calls.length > 0) {
                for (const toolCall of assistantMessage.tool_calls) {
                    const funcName = toolCall.function.name;
                    let parsedArgs = {};
                    try {
                        parsedArgs = JSON.parse(toolCall.function.arguments || '{}');
                    } catch (pErr) {
                        logger.error('AdminCopilot: Failed to parse tool arguments JSON', pErr);
                    }

                    const toolResult = await executeAdminTool(funcName, parsedArgs, adminContext);

                    executedTools.push({
                        tool_name: funcName,
                        args: parsedArgs,
                        result: toolResult
                    });

                    // Añadir respuesta de la herramienta al historial
                    history.push({
                        role: 'tool',
                        tool_call_id: toolCall.id,
                        content: JSON.stringify(toolResult)
                    });
                }
                // Continuar el bucle para que el modelo redacte su respuesta con los datos de las herramientas
            } else {
                // El modelo respondió directamente al usuario
                return {
                    reply: assistantMessage.content || '',
                    executedTools,
                    sessionId
                };
            }
        }

        // Si superó el límite de iteraciones de herramientas
        const lastMsg = history[history.length - 1];
        return {
            reply: lastMsg?.content || 'Operación completada con éxito.',
            executedTools,
            sessionId
        };
    },

    /**
     * Limpia el historial de una sesión del administrador
     */
    clearSession(sessionId) {
        if (sessionsStore.has(sessionId)) {
            sessionsStore.delete(sessionId);
        }
        return { success: true };
    },

    /**
     * Retorna el historial actual de una sesión
     */
    getSessionMessages(sessionId) {
        const history = sessionsStore.get(sessionId) || [];
        return history.filter(m => m.role === 'user' || m.role === 'assistant');
    },

    /**
     * Verifica si un número de teléfono pertenece a un administrador autorizado
     */
    async isAuthorizedAdminPhone(phoneNumber) {
        if (!phoneNumber) return false;
        const clean = String(phoneNumber).replace(/[^\d+]/g, '');

        // 1. Verificar variable de entorno ADMIN_PHONE_NUMBERS (ej: "+573001234567,+57310...")
        const envAdmins = (process.env.ADMIN_PHONE_NUMBERS || '')
            .split(',')
            .map(p => p.trim().replace(/[^\d+]/g, ''))
            .filter(Boolean);

        if (envAdmins.some(adminPhone => clean === adminPhone || clean.endsWith(adminPhone.replace('+', '')))) {
            return true;
        }

        // 2. Verificar en public.profiles si existe algún usuario ADMIN con este teléfono
        try {
            const { data: profile } = await supabaseAdmin
                .from('profiles')
                .select('id, role')
                .eq('role', 'ADMIN')
                .maybeSingle();

            // Si el admin principal está registrado
            if (profile) {
                const { data: user } = await supabaseAdmin
                    .from('users')
                    .select('phone_number')
                    .eq('id', profile.id)
                    .maybeSingle();

                if (user?.phone_number && user.phone_number.includes(clean.replace('+', ''))) {
                    return true;
                }
            }
        } catch (_) {}

        return false;
    }
};
