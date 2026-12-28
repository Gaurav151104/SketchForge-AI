import { selectV3Steps } from './smart-selection-v3.mjs';
import { selectSteps } from './smart-selection-engine.mjs';
import { selectV2Steps } from './smart-selection-v2.mjs';

// V1 is the default for callers of the existing client. Comparison is opt-in.
export function* runSteps(features, options) {
  if (options.version !== 2 && options.version !== 3) return yield* selectSteps(features, options);
  const start=performance.now();
  const run=options.version===3?selectV3Steps:selectV2Steps;
  const result=yield* run(features,options);
  if (!options.compare) return result;
  const split=performance.now();
  const baseline=yield* selectSteps(features,options);
  return { ...result, baseline, [options.version===3?'v3Ms':'v2Ms']:split-start, v1Ms:performance.now()-split };
}
