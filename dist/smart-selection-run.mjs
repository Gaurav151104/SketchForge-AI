import { selectSteps } from './smart-selection-engine.mjs';
import { selectV2Steps } from './smart-selection-v2.mjs';

// V1 is the default for callers of the existing client. Comparison is opt-in.
export function* runSteps(features, options) {
  if (options.version !== 2) return yield* selectSteps(features, options);
  const start=performance.now();
  const result=yield* selectV2Steps(features,options);
  if (!options.compare) return result;
  const split=performance.now();
  const baseline=yield* selectSteps(features,options);
  return { ...result, baseline, v2Ms:split-start, v1Ms:performance.now()-split };
}
