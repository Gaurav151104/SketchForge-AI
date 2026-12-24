import type { Config } from '../config.ts';
import type { Logger } from '../lib/logger.ts';
import { ComfyUIProvider } from './comfyui/comfyProvider.ts';
import { MockProvider } from './mock/mockProvider.ts';
import type { ImageProvider } from './types.ts';

export function createProvider(config: Config, logger: Logger): ImageProvider {
  switch (config.PROVIDER) {
    case 'mock':
      return new MockProvider({ stepMs: config.MOCK_STEP_MS, failRate: config.MOCK_FAIL_RATE });
    case 'comfyui':
      logger.info('Using ComfyUI provider', { url: config.COMFYUI_URL });
      return new ComfyUIProvider({
        url: config.COMFYUI_URL,
        checkpoint: config.COMFYUI_CHECKPOINT,
        inpaintCheckpoint: config.COMFYUI_INPAINT_CHECKPOINT,
        controlnet: config.COMFYUI_CONTROLNET,
        maxSide: config.COMFYUI_MAX_SIDE,
        cfg: config.COMFYUI_CFG,
        pollMs: config.COMFYUI_POLL_MS,
        pollErrorToleranceMs: config.COMFYUI_POLL_ERROR_TOLERANCE_MS,
        lostJobGraceMs: config.COMFYUI_LOST_JOB_GRACE_MS,
        freeMemoryAfterJob: config.COMFYUI_FREE_MEMORY_AFTER_JOB,
        colorGuideDenoise: config.COMFYUI_COLOR_GUIDE_DENOISE,
      });
  }
}
