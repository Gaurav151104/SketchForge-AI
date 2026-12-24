import { ProviderError } from '../types.ts';
import type { ApiWorkflow } from './workflow.ts';

export interface ComfyImageRef {
  filename: string;
  subfolder: string;
  type: string;
}

export interface ComfyHistoryEntry {
  outputs?: Record<string, { images?: ComfyImageRef[] }>;
  status?: { status_str?: string; completed?: boolean; messages?: [string, Record<string, unknown>][] };
}

export type ComfyMessage = { type: string; data?: Record<string, unknown> };

export type ConnectionProblem = 'refused' | 'timeout' | 'reset' | 'dns' | 'network';

/** Maps a fetch failure to something a person can act on. */
export function classifyConnectionError(err: unknown): ConnectionProblem {
  const e = err as { name?: string; code?: string; cause?: { code?: string; name?: string } };
  const code = e?.cause?.code ?? e?.code ?? '';
  const name = e?.name ?? e?.cause?.name ?? '';
  if (code === 'ECONNREFUSED') return 'refused';
  if (name === 'TimeoutError' || /TIMEOUT|ETIMEDOUT/.test(code)) return 'timeout';
  if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET' || code === 'EPIPE') return 'reset';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'dns';
  return 'network';
}

const PROBLEM_TEXT: Record<ConnectionProblem, string> = {
  refused: 'is not running (connection refused). Start ComfyUI and try again',
  timeout: 'did not answer in time. It may be busy loading a model or out of memory',
  reset: 'dropped the connection. It may have crashed or restarted',
  dns: 'host name could not be resolved. Check COMFYUI_URL',
  network: 'could not be reached. Check COMFYUI_URL and that ComfyUI is running',
};

export class ComfyUnavailableError extends ProviderError {
  readonly problem: ConnectionProblem;
  constructor(baseUrl: string, problem: ConnectionProblem, cause?: unknown) {
    super('PROVIDER_UNAVAILABLE', `ComfyUI at ${baseUrl} ${PROBLEM_TEXT[problem]}.`, { retryable: true, cause });
    this.problem = problem;
  }
}

/** Thin wrapper over ComfyUI's HTTP and WebSocket API. */
/** Largest image accepted from ComfyUI's /view. */
export const MAX_RESULT_BYTES = 64 * 1024 * 1024;

export class ComfyClient {
  readonly baseUrl: string;
  readonly clientId: string;
  private readonly timeoutMs: number;
  constructor(baseUrl: string, clientId: string, timeoutMs = 15_000) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.clientId = clientId;
    this.timeoutMs = timeoutMs;
  }

  /**
   * Every call gets its own timeout so a hung ComfyUI cannot stall a job forever.
   * An abort from the caller is re-thrown unchanged (cancel, shutdown, job timeout).
   */
  private async request(pathname: string, init: RequestInit = {}, timeoutMs = this.timeoutMs): Promise<Response> {
    const outer = init.signal ?? undefined;
    const signal = outer ? AbortSignal.any([outer, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
    try {
      return await fetch(this.baseUrl + pathname, { ...init, signal });
    } catch (err) {
      if (outer?.aborted) throw outer.reason;
      throw new ComfyUnavailableError(this.baseUrl, signal.aborted ? 'timeout' : classifyConnectionError(err), err);
    }
  }

  private async json<T>(pathname: string, init: RequestInit = {}): Promise<T> {
    const res = await this.request(pathname, init);
    if (!res.ok) throw new ProviderError('PROVIDER_HTTP_ERROR', `ComfyUI ${pathname} returned HTTP ${res.status}.`, { retryable: res.status >= 500 });
    return (await res.json()) as T;
  }

  systemStats(signal?: AbortSignal) {
    return this.json<{ system?: Record<string, unknown>; devices?: Record<string, unknown>[] }>('/system_stats', { signal });
  }

  /** Names accepted by one input of a node type, e.g. installed checkpoints. */
  async optionsFor(nodeClass: string, input: string, signal?: AbortSignal): Promise<string[]> {
    const info = await this.json<Record<string, { input?: { required?: Record<string, unknown[]> } }>>(
      `/object_info/${encodeURIComponent(nodeClass)}`,
      { signal },
    );
    const spec = info[nodeClass]?.input?.required?.[input]?.[0];
    return Array.isArray(spec) ? spec.map(String) : [];
  }

  /** Whether ComfyUI provides a node type (unknown types answer {} or 404). */
  async hasNode(nodeClass: string, signal?: AbortSignal): Promise<boolean> {
    const res = await this.request(`/object_info/${encodeURIComponent(nodeClass)}`, { signal });
    if (res.status === 404) return false;
    if (!res.ok) throw new ProviderError('PROVIDER_HTTP_ERROR', `ComfyUI /object_info returned HTTP ${res.status}.`);
    const info = (await res.json()) as Record<string, unknown>;
    return nodeClass in info;
  }

  /** Prompt ids ComfyUI is running or holding in its queue. */
  async queueState(signal?: AbortSignal): Promise<{ running: string[]; pending: string[] }> {
    const q = await this.json<{ queue_running?: unknown[][]; queue_pending?: unknown[][] }>('/queue', { signal });
    const ids = (items?: unknown[][]) => (items ?? []).map((item) => String(item?.[1] ?? ''));
    return { running: ids(q.queue_running), pending: ids(q.queue_pending) };
  }

  /** Asks ComfyUI to unload models and free cached memory. Best effort. */
  async free(): Promise<boolean> {
    try {
      const res = await this.request(
        '/free',
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }) },
        5000,
      );
      return res.ok;
    } catch {
      return false;
    }
  }

  /** Measures one round trip to /system_stats. */
  async ping(signal?: AbortSignal): Promise<number> {
    const start = performance.now();
    await this.systemStats(signal);
    return Math.round(performance.now() - start);
  }

  /** Uploads to ComfyUI's input folder. Returns the name to put in a LoadImage node. */
  async uploadImage(data: Buffer, filename: string, signal: AbortSignal): Promise<string> {
    const form = new FormData();
    form.append('image', new Blob([new Uint8Array(data)], { type: 'image/png' }), filename);
    form.append('subfolder', 'sketchforge');
    form.append('type', 'input');
    form.append('overwrite', 'true');
    const ref = await this.json<{ name: string; subfolder?: string }>('/upload/image', { method: 'POST', body: form, signal });
    return ref.subfolder ? `${ref.subfolder}/${ref.name}` : ref.name;
  }

  async queuePrompt(prompt: ApiWorkflow, signal: AbortSignal): Promise<string> {
    const res = await this.request('/prompt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, client_id: this.clientId }),
      signal,
    });
    const body = (await res.json().catch(() => ({}))) as {
      prompt_id?: string;
      error?: { message?: string; details?: string } | string;
      node_errors?: Record<string, { errors?: { message?: string; details?: string }[] }>;
    };
    if (!res.ok || !body.prompt_id) {
      const nodeErrors = Object.entries(body.node_errors ?? {}).flatMap(([node, e]) =>
        (e.errors ?? []).map((x) => `node ${node}: ${x.message ?? ''}${x.details ? ` (${x.details})` : ''}`),
      );
      const top = typeof body.error === 'string' ? body.error : body.error?.message;
      throw new ProviderError(
        'WORKFLOW_INVALID',
        ['ComfyUI rejected the workflow', top, ...nodeErrors].filter(Boolean).join('. ').slice(0, 500),
        { retryable: res.status >= 500 },
      );
    }
    return body.prompt_id;
  }

  async history(promptId: string, signal: AbortSignal): Promise<ComfyHistoryEntry | undefined> {
    const all = await this.json<Record<string, ComfyHistoryEntry>>(`/history/${encodeURIComponent(promptId)}`, { signal });
    return all[promptId];
  }

  async view(ref: ComfyImageRef, signal: AbortSignal): Promise<Buffer> {
    const q = new URLSearchParams({ filename: ref.filename, subfolder: ref.subfolder, type: ref.type });
    const res = await this.request(`/view?${q}`, { signal });
    if (!res.ok) throw new ProviderError('PROVIDER_BAD_OUTPUT', `ComfyUI could not serve the result (HTTP ${res.status}).`, { retryable: true });
    // A result is a few MB at most. Refuse anything far larger instead of buffering it.
    const tooBig = () => new ProviderError('PROVIDER_BAD_OUTPUT', 'ComfyUI returned an unexpectedly large result.', { retryable: false });
    if (Number(res.headers.get('content-length') ?? 0) > MAX_RESULT_BYTES) {
      await res.body?.cancel().catch(() => undefined);
      throw tooBig();
    }
    const data = Buffer.from(await res.arrayBuffer());
    if (data.length > MAX_RESULT_BYTES) throw tooBig();
    return data;
  }

  /** Best effort: remove from the queue if pending, interrupt if executing. */
  async cancel(promptId: string): Promise<void> {
    const signal = AbortSignal.timeout(3000);
    const post = (pathname: string, body: unknown) =>
      fetch(this.baseUrl + pathname, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      }).catch(() => undefined);
    await Promise.all([post('/queue', { delete: [promptId] }), post('/interrupt', { prompt_id: promptId })]);
  }

  /** Opens the progress socket. Returns null if it cannot be created; callers fall back to polling. */
  connect(onMessage: (m: ComfyMessage) => void): WebSocket | null {
    try {
      const url = new URL(`/ws?clientId=${encodeURIComponent(this.clientId)}`, this.baseUrl);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(url);
      ws.addEventListener('message', (e) => {
        if (typeof e.data !== 'string') return; // binary frames are latent previews
        try {
          onMessage(JSON.parse(e.data) as ComfyMessage);
        } catch {
          /* ignore malformed frames */
        }
      });
      ws.addEventListener('error', () => {
        /* polling covers it */
      });
      return ws;
    } catch {
      return null;
    }
  }
}
