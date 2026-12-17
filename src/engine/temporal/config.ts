export interface TemporalConfig {
  enabled: boolean;
  address: string;
  namespace: string;
  taskQueue: string;
  minResponseDelaySec: number;
  maxResponseDelaySec: number;
}

export function isTemporalEnabled(): boolean {
  return process.env.USE_TEMPORAL_WORKFLOWS === 'true';
}

export function getTemporalConfig(): TemporalConfig {
  const minDelay = Math.max(1, parseInt(process.env.MIN_RESPONSE_DELAY_SEC || '60', 10) || 60);
  const maxDelay = Math.max(minDelay, parseInt(process.env.MAX_RESPONSE_DELAY_SEC || '300', 10) || 300);

  return {
    enabled: isTemporalEnabled(),
    address: (process.env.TEMPORAL_ADDRESS || 'localhost:7233').trim(),
    namespace: (process.env.TEMPORAL_NAMESPACE || 'default').trim(),
    taskQueue: (process.env.TEMPORAL_TASK_QUEUE || 'mas3-core-queue').trim(),
    minResponseDelaySec: minDelay,
    maxResponseDelaySec: maxDelay,
  };
}

export function calculateHumanDelayMs(): number {
  const { minResponseDelaySec, maxResponseDelaySec } = getTemporalConfig();
  const seconds = Math.floor(Math.random() * (maxResponseDelaySec - minResponseDelaySec + 1)) + minResponseDelaySec;
  return seconds * 1000;
}
