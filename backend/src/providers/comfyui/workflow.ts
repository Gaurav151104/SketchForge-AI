import { readFileSync } from 'node:fs';
import path from 'node:path';
import { BACKEND_ROOT } from '../../config.ts';

export const WORKFLOW_DIR = path.join(BACKEND_ROOT, 'workflows');

export type ApiWorkflow = Record<string, { class_type: string; inputs: Record<string, unknown>; _meta?: unknown }>;
export type BindingValue = string | number | boolean;

export interface Workflow {
  name: string;
  graph: ApiWorkflow;
  /** Node id of the SaveImage node whose output is the result. */
  output: string;
  /** Logical name → [node id, input field]. */
  inputs: Record<string, [string, string]>;
}

/**
 * Loads a ComfyUI API-format workflow and its bindings file. Bindings keep node
 * ids out of the code, so a workflow can be re-exported from ComfyUI ("Save
 * (API)") and re-bound without code changes.
 */
export function loadWorkflow(name: string, dir = WORKFLOW_DIR): Workflow {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`Invalid workflow name: ${name}`);
  const graph = JSON.parse(readFileSync(path.join(dir, `${name}.json`), 'utf8')) as ApiWorkflow;
  const bindings = JSON.parse(readFileSync(path.join(dir, `${name}.bindings.json`), 'utf8')) as {
    output: string;
    inputs: Record<string, [string, string]>;
  };
  const out = graph[bindings.output];
  if (out?.class_type !== 'SaveImage') throw new Error(`${name}: output node ${bindings.output} must be a SaveImage node.`);
  for (const [key, [node, field]] of Object.entries(bindings.inputs)) {
    if (!graph[node]) throw new Error(`${name}: binding "${key}" points to missing node ${node}.`);
    if (!(field in graph[node].inputs)) throw new Error(`${name}: node ${node} has no input "${field}" (binding "${key}").`);
  }
  return { name, graph, output: bindings.output, inputs: bindings.inputs };
}

/** Returns a copy of the graph with the values written into their bound inputs. */
export function bindWorkflow(wf: Workflow, values: Record<string, BindingValue>): ApiWorkflow {
  const graph = structuredClone(wf.graph);
  for (const [key, value] of Object.entries(values)) {
    const target = wf.inputs[key];
    if (!target) throw new Error(`${wf.name}: no binding named "${key}".`);
    graph[target[0]]!.inputs[target[1]] = value;
  }
  for (const node of Object.values(graph)) delete node._meta;
  return graph;
}
