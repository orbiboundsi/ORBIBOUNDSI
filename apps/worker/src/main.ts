import { createWorkerClient } from './repository.js';
import { claimAndProcess } from './pipeline.js';
import { loadWorkerConfig, workerThresholds } from './config.js';

const config = loadWorkerConfig();
const client = createWorkerClient();

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

try {
  await claimAndProcess(client, config.stacApiUrl, config.stacCollection, config.workerId, config.maxAssets, config.staleAfterMinutes, workerThresholds(config));
} catch (error: unknown) {
  console.error(JSON.stringify({ event: 'worker_run_failed', workerId: config.workerId, error: errorMessage(error) }));
  process.exitCode = 1;
}
