import { Client, Connection, WorkflowNotFoundError } from '@temporalio/client';
import { importLegacyModule } from '../legacyBridge.js';
import { calculateHumanDelayMs, getTemporalConfig } from './config.js';
import type {
  DebouncedMessagePayload,
  EventAutomationStep,
  MessagingChannel,
} from './types.js';
import {
  chatDebounceWorkflow,
  humanPausedSignal,
  newMessageSignal,
} from './workflows/chatDebounceWorkflow.js';
import {
  customerRepliedSignal,
  eventAutomationWorkflow,
} from './workflows/eventAutomationWorkflow.js';

let clientPromise: Promise<Client> | null = null;

export async function getTemporalClient(): Promise<Client> {
  if (!clientPromise) {
    const cfg = getTemporalConfig();
    clientPromise = (async () => {
      const connection = await Connection.connect({ address: cfg.address });
      return new Client({
        connection,
        namespace: cfg.namespace,
      });
    })().catch((err) => {
      clientPromise = null;
      throw err;
    });
  }
  return clientPromise;
}

export async function enqueueDebouncedChatMessage(params: {
  chatId: string;
  userPhone: string;
  userId: string;
  channel?: MessagingChannel;
  messageContent: string;
  delayMs?: number;
}): Promise<{ workflowId: string }> {
  const cfg = getTemporalConfig();
  const client = await getTemporalClient();
  const workflowId = `chat-debounce-${params.chatId}`;
  const delayMs = params.delayMs ?? calculateHumanDelayMs();

  const payload: DebouncedMessagePayload = {
    messageContent: params.messageContent,
    receivedAtIso: new Date().toISOString(),
  };

  // Pasar initialMessage como undefined para que signalWithStart agregue el primer mensaje
  // exclusivamente vía newMessageSignal sin duplicarlo.
  await client.workflow.signalWithStart(chatDebounceWorkflow, {
    taskQueue: cfg.taskQueue,
    workflowId,
    args: [
      {
        chatId: params.chatId,
        userPhone: params.userPhone,
        userId: params.userId,
        channel: params.channel || 'whatsapp',
        delayMs,
      },
    ],
    signal: newMessageSignal,
    signalArgs: [payload],
  });

  return { workflowId };
}

export async function signalHumanPaused(chatId: string, reason = 'human_handoff'): Promise<boolean> {
  if (!chatId) return false;
  try {
    const client = await getTemporalClient();
    const handle = client.workflow.getHandle(`chat-debounce-${chatId}`);
    await handle.signal(humanPausedSignal, reason);
    return true;
  } catch (err) {
    if (err instanceof WorkflowNotFoundError) {
      return false;
    }
    throw err;
  }
}

function matchesFilter(filterJson: Record<string, any> | null, payload: Record<string, any>): boolean {
  if (!filterJson || Object.keys(filterJson).length === 0) return true;
  for (const [key, expected] of Object.entries(filterJson)) {
    if (expected === undefined || expected === null || expected === '') continue;
    if (payload[key] !== expected) return false;
  }
  return true;
}

export async function triggerEventAutomations(params: {
  eventType: string;
  chatId: string;
  payload?: Record<string, any>;
}): Promise<string[]> {
  const { eventType, chatId, payload = {} } = params;
  if (!chatId || !eventType) return [];

  const cfg = getTemporalConfig();
  const client = await getTemporalClient();
  const { supabaseAdmin } = await importLegacyModule('services/supabase.js');

  const startedWorkflowIds: string[] = [];

  // 1. Leer automatizaciones declarativas de event_automations
  const { data: eventAutos } = await supabaseAdmin
    .from('event_automations')
    .select('*')
    .eq('event_type', eventType)
    .eq('is_active', true);

  for (const auto of eventAutos || []) {
    const steps: EventAutomationStep[] = Array.isArray(auto.steps) ? auto.steps : [];
    if (steps.length === 0) continue;
    if (!matchesFilter(auto.filter_json, payload)) continue;

    const workflowId = `event-auto-${auto.id}-${chatId}-${Date.now()}`;
    await client.workflow.start(eventAutomationWorkflow, {
      taskQueue: cfg.taskQueue,
      workflowId,
      args: [
        {
          automationId: String(auto.id),
          automationName: String(auto.name || 'Automatización'),
          eventType,
          chatId,
          payload,
          steps,
        },
      ],
    });
    startedWorkflowIds.push(workflowId);
  }

  // 2. Compatibilidad con flujos existentes en automation_flows para stage.changed
  if (eventType === 'stage.changed' && payload.stage) {
    const { data: legacyFlows } = await supabaseAdmin
      .from('automation_flows')
      .select('*')
      .eq('trigger_type', 'stage_change')
      .eq('trigger_stage', payload.stage)
      .eq('is_active', true);

    for (const flow of legacyFlows || []) {
      const steps: EventAutomationStep[] = Array.isArray(flow.steps) ? flow.steps : [];
      if (steps.length === 0) continue;

      const workflowId = `event-auto-${flow.id}-${chatId}-${Date.now()}`;
      await client.workflow.start(eventAutomationWorkflow, {
        taskQueue: cfg.taskQueue,
        workflowId,
        args: [
          {
            automationId: String(flow.id),
            automationName: String(flow.name || 'Flujo CRM'),
            eventType,
            chatId,
            payload,
            steps,
          },
        ],
      });
      startedWorkflowIds.push(workflowId);
    }
  }

  return startedWorkflowIds;
}

export async function signalCustomerReplied(chatId: string): Promise<number> {
  if (!chatId) return 0;
  const client = await getTemporalClient();

  let signalled = 0;
  const query = `ExecutionStatus = 'Running' AND WorkflowType = 'eventAutomationWorkflow'`;
  for await (const wf of client.workflow.list({ query })) {
    if (wf.workflowId.includes(`-${chatId}-`)) {
      try {
        await client.workflow.getHandle(wf.workflowId).signal(customerRepliedSignal);
        signalled += 1;
      } catch (err) {
        if (!(err instanceof WorkflowNotFoundError)) {
          throw err;
        }
      }
    }
  }

  return signalled;
}
