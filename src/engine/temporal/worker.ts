import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NativeConnection, Worker } from '@temporalio/worker';
import { getTemporalConfig } from './config.js';
import { chatActivities } from './activities/chatActivities.js';
import { automationActivities } from './activities/automationActivities.js';

async function runWorker() {
  const cfg = getTemporalConfig();
  const currentFile = fileURLToPath(import.meta.url);
  const currentDir = path.dirname(currentFile);
  const ext = currentFile.endsWith('.ts') ? '.ts' : '.js';
  const workflowsPath = path.join(currentDir, 'workflows', `index${ext}`);

  console.log(`[Temporal Worker] Connecting to ${cfg.address} (namespace=${cfg.namespace}, queue=${cfg.taskQueue})`);
  const connection = await NativeConnection.connect({
    address: cfg.address,
  });

  const worker = await Worker.create({
    connection,
    namespace: cfg.namespace,
    taskQueue: cfg.taskQueue,
    workflowsPath,
    activities: {
      ...chatActivities,
      ...automationActivities,
    },
  });

  const shutdown = async (signal: string) => {
    console.log(`[Temporal Worker] Received ${signal}, shutting down gracefully...`);
    worker.shutdown();
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  console.log(`[Temporal Worker] Listening on task queue "${cfg.taskQueue}"`);
  await worker.run();
  await connection.close();
}

runWorker().catch((err) => {
  console.error('[Temporal Worker] Fatal error:', err);
  process.exit(1);
});
