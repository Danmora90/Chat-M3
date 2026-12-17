import {
  condition,
  defineQuery,
  defineSignal,
  proxyActivities,
  setHandler,
} from '@temporalio/workflow';
import type { AutomationActivities } from '../activities/automationActivities.js';
import type {
  AutomationDelayUnit,
  EventAutomationInput,
  EventAutomationProgress,
} from '../types.js';

export const customerRepliedSignal = defineSignal('customerReplied');
export const cancelAutomationSignal = defineSignal('cancelAutomation');
export const automationProgressQuery = defineQuery<EventAutomationProgress>('automationProgress');

const {
  sendWhatsAppTemplateActivity,
  notifyAdminActivity,
  executeWebhookActivity,
  updateChatStageActivity,
  logSkippedActionActivity,
} = proxyActivities<AutomationActivities>({
  startToCloseTimeout: '1 minute',
  retry: {
    initialInterval: '2 seconds',
    backoffCoefficient: 2,
    maximumAttempts: 3,
  },
});

function toDelayMs(value?: number, unit?: AutomationDelayUnit): number {
  const numeric = Math.max(0, Number(value || 0));
  if (numeric === 0) return 0;

  switch (unit) {
    case 'seconds':
      return numeric * 1000;
    case 'minutes':
      return numeric * 60 * 1000;
    case 'days':
      return numeric * 24 * 60 * 60 * 1000;
    case 'hours':
    default:
      return numeric * 60 * 60 * 1000;
  }
}

export async function eventAutomationWorkflow(
  input: EventAutomationInput
): Promise<EventAutomationProgress> {
  let customerReplied = false;
  let cancelled = false;
  let currentStepIndex = 0;
  let status: EventAutomationProgress['status'] = 'running';

  setHandler(customerRepliedSignal, () => {
    customerReplied = true;
  });

  setHandler(cancelAutomationSignal, () => {
    cancelled = true;
  });

  setHandler(automationProgressQuery, () => ({
    automationId: input.automationId,
    chatId: input.chatId,
    currentStepIndex,
    totalSteps: input.steps.length,
    customerReplied,
    cancelled,
    status,
  }));

  for (let i = 0; i < input.steps.length; i++) {
    currentStepIndex = i;
    const step = input.steps[i];
    const conditionType = step.condition_type || step.condition || 'if_no_reply';
    const delayMs = toDelayMs(step.delay_value, step.delay_unit);

    if (delayMs > 0) {
      const interrupted = await condition(
        () => cancelled || (conditionType === 'if_no_reply' && customerReplied),
        delayMs
      );
      if (interrupted) {
        status = cancelled ? 'cancelled' : 'stopped_customer_replied';
        return {
          automationId: input.automationId,
          chatId: input.chatId,
          currentStepIndex,
          totalSteps: input.steps.length,
          customerReplied,
          cancelled,
          status,
        };
      }
    }

    if (cancelled) {
      status = 'cancelled';
      break;
    }

    if (conditionType === 'if_no_reply' && customerReplied) {
      status = 'stopped_customer_replied';
      break;
    }

    switch (step.action_type) {
      case 'send_template':
        await sendWhatsAppTemplateActivity({
          chatId: input.chatId,
          automationName: input.automationName,
          step,
        });
        break;
      case 'notify_admin':
        await notifyAdminActivity({
          chatId: input.chatId,
          automationName: input.automationName,
          stepIndex: i,
          step,
        });
        break;
      case 'http_webhook':
        await executeWebhookActivity({
          chatId: input.chatId,
          step,
          eventPayload: input.payload,
        });
        break;
      case 'update_stage':
        await updateChatStageActivity({
          chatId: input.chatId,
          stage: String(step.action_payload?.stage || step.stage || ''),
        });
        break;
      case 'send_email':
        await logSkippedActionActivity({
          chatId: input.chatId,
          actionType: 'send_email',
          reason: 'Email provider not configured in Phase 1',
        });
        break;
      default:
        await logSkippedActionActivity({
          chatId: input.chatId,
          actionType: String(step.action_type),
          reason: 'Unsupported action_type',
        });
        break;
    }
  }

  if (status === 'running') {
    status = 'completed';
  }

  return {
    automationId: input.automationId,
    chatId: input.chatId,
    currentStepIndex,
    totalSteps: input.steps.length,
    customerReplied,
    cancelled,
    status,
  };
}
