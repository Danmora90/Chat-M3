import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';
import {
  chatDebounceWorkflow,
  humanPausedSignal,
  newMessageSignal,
} from '../workflows/chatDebounceWorkflow.js';
import {
  customerRepliedSignal,
  eventAutomationWorkflow,
} from '../workflows/eventAutomationWorkflow.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workflowsPath = path.resolve(__dirname, '../../../../dist-engine/temporal/workflows/index.js');

describe('Phase 1 Temporal Workflows', () => {
  let testEnv: TestWorkflowEnvironment;

  before(async () => {
    testEnv = await TestWorkflowEnvironment.createTimeSkipping();
  });

  after(async () => {
    await testEnv?.teardown();
  });

  it('chatDebounceWorkflow agrupa múltiples mensajes y llama una sola vez al agente', async () => {
    const processedTurns: Array<{ chatId: string; combinedMessage: string; messageCount: number }> = [];

    const worker = await Worker.create({
      connection: testEnv.nativeConnection,
      taskQueue: 'test-debounce-queue',
      workflowsPath,
      activities: {
        async processBufferedChatTurnActivity(input: any) {
          processedTurns.push({
            chatId: input.chatId,
            combinedMessage: input.combinedMessage,
            messageCount: input.messageCount,
          });
          return { status: 'completed' };
        },
        async extractNameOnPausedChatActivity() {
          return;
        },
      },
    });

    await worker.runUntil(async () => {
      const handle = await testEnv.client.workflow.signalWithStart(chatDebounceWorkflow, {
        taskQueue: 'test-debounce-queue',
        workflowId: 'test-debounce-chat-1',
        args: [
          {
            chatId: 'chat-1',
            userPhone: '+573001112233',
            userId: 'user-1',
            channel: 'whatsapp',
            delayMs: 120_000,
          },
        ],
        signal: newMessageSignal,
        signalArgs: [{ messageContent: 'Hola Felipe', receivedAtIso: new Date().toISOString() }],
      });

      await handle.signal(newMessageSignal, {
        messageContent: 'Tengo un apartamento de 65 m2',
        receivedAtIso: new Date().toISOString(),
      });

      const result = await handle.result();
      assert.equal(result.status, 'completed');
      assert.equal(result.messageCount, 2);
      assert.equal(processedTurns.length, 1);
      assert.equal(processedTurns[0].combinedMessage, 'Hola Felipe\nTengo un apartamento de 65 m2');
      assert.equal(processedTurns[0].messageCount, 2);
    });
  });

  it('chatDebounceWorkflow cancela inmediatamente cuando llega humanPausedSignal', async () => {
    let agentInvoked = false;
    let pausedNameExtracted = false;

    const worker = await Worker.create({
      connection: testEnv.nativeConnection,
      taskQueue: 'test-debounce-pause-queue',
      workflowsPath,
      activities: {
        async processBufferedChatTurnActivity() {
          agentInvoked = true;
          return { status: 'completed' };
        },
        async extractNameOnPausedChatActivity() {
          pausedNameExtracted = true;
        },
      },
    });

    await worker.runUntil(async () => {
      const handle = await testEnv.client.workflow.signalWithStart(chatDebounceWorkflow, {
        taskQueue: 'test-debounce-pause-queue',
        workflowId: 'test-debounce-chat-pause',
        args: [
          {
            chatId: 'chat-pause',
            userPhone: '+573001112233',
            userId: 'user-2',
            channel: 'whatsapp',
            delayMs: 180_000,
          },
        ],
        signal: newMessageSignal,
        signalArgs: [{ messageContent: 'Quiero hablar con un asesor', receivedAtIso: new Date().toISOString() }],
      });

      await handle.signal(humanPausedSignal, 'manual_advisor_takeover');

      const result = await handle.result();
      assert.equal(result.status, 'cancelled_human_handoff');
      assert.equal(agentInvoked, false);
      assert.equal(pausedNameExtracted, true);
    });
  });

  it('eventAutomationWorkflow ejecuta pasos con espera de 2 horas y se detiene si el cliente responde', async () => {
    const sentTemplates: Array<{ chatId: string; templateSid?: string }> = [];

    const worker = await Worker.create({
      connection: testEnv.nativeConnection,
      taskQueue: 'test-automation-queue',
      workflowsPath,
      activities: {
        async sendWhatsAppTemplateActivity(input: any) {
          sentTemplates.push({ chatId: input.chatId, templateSid: input.step.template_sid });
          return { status: 'sent', messageSid: 'SM123' };
        },
        async notifyAdminActivity() {
          return { status: 'notified', notifiedCount: 1 };
        },
        async executeWebhookActivity() {
          return { status: 'executed', httpStatus: 200 };
        },
        async updateChatStageActivity() {
          return { status: 'updated' };
        },
        async logSkippedActionActivity() {
          return { status: 'skipped' };
        },
      },
    });

    await worker.runUntil(async () => {
      // Caso 1: Sin respuesta -> ejecuta el paso tras esperar 2 horas (time-skipped)
      const h1 = await testEnv.client.workflow.start(eventAutomationWorkflow, {
        taskQueue: 'test-automation-queue',
        workflowId: 'test-auto-completed',
        args: [
          {
            automationId: 'auto-1',
            automationName: 'Seguimiento 2h',
            eventType: 'stage.changed',
            chatId: 'chat-a',
            steps: [
              {
                delay_value: 2,
                delay_unit: 'hours',
                condition_type: 'if_no_reply',
                action_type: 'send_template',
                template_sid: 'HX12345',
              },
            ],
          },
        ],
      });

      const res1 = await h1.result();
      assert.equal(res1.status, 'completed');
      assert.equal(sentTemplates.length, 1);
      assert.equal(sentTemplates[0].templateSid, 'HX12345');

      // Caso 2: Cliente responde antes -> se detiene sin enviar plantilla
      const h2 = await testEnv.client.workflow.start(eventAutomationWorkflow, {
        taskQueue: 'test-automation-queue',
        workflowId: 'test-auto-replied',
        args: [
          {
            automationId: 'auto-1',
            automationName: 'Seguimiento 2h',
            eventType: 'stage.changed',
            chatId: 'chat-b',
            steps: [
              {
                delay_value: 2,
                delay_unit: 'hours',
                condition_type: 'if_no_reply',
                action_type: 'send_template',
                template_sid: 'HX99999',
              },
            ],
          },
        ],
      });

      await h2.signal(customerRepliedSignal);
      const res2 = await h2.result();
      assert.equal(res2.status, 'stopped_customer_replied');
      assert.equal(sentTemplates.length, 1);
    });
  });
});
