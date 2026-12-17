import { bindings, defineConfig, triggers } from 'cf/config';
import * as entrypoint from './worker/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'kaizen-flow',
    compatibilityDate: '2026-12-17',
    entrypoint,
    assets: {
      notFoundHandling: 'single-page-application',
      runWorkerFirst: ['/health'],
    },
    env: {
      ASSETS: bindings.assets(),
    },
    triggers: {
      crons: [triggers.cron({ schedule: '0 9 */3 * *' })],
    },
    observability: {
      enabled: true,
      logs: {
        enabled: true,
        headSamplingRate: 1,
      },
      traces: {
        enabled: true,
        headSamplingRate: 0.1,
      },
    },
  },
});
