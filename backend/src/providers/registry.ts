import type { Config } from '../config.ts';
import type { Logger } from '../lib/logger.ts';
import { MockProvider } from './mock/mockProvider.ts';
import type { ImageProvider } from './types.ts';

export function createProvider(config: Config, _logger: Logger): ImageProvider {
  switch (config.PROVIDER) {
    case 'mock':
      return new MockProvider({ stepMs: config.MOCK_STEP_MS, failRate: config.MOCK_FAIL_RATE });
    default:
      throw new Error(`Provider "${config.PROVIDER}" is not available.`);
  }
}
