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

const unavailable = (baseUrl: string, cause?: unknown) =>
  new ProviderError('PROVIDER_UNAVAILABLE', `ComfyUI is not reachable at ${baseUrl}. Start it and try again.`, {
    retryable: true,
    cause,
  });

/** Thin wrapper over ComfyUI's HTTP and WebSocket API. */
export class ComfyClient {
  readonly baseUrl: string;
  readonly clientId: string;
  constructor(baseUrl: string, clientId: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.clientId = clientId;
  }

  private async request(pathname: string, init: RequestInit = {}): Promise<Response> {
    try {
      return await fetch(this.baseUrl + pathname, init);
    } catch (err) {
      if (init.signal?.aborted) throw init.signal.reason;
      throw unavailable(this.baseUrl, err);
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
    return Buffer.from(await res.arrayBuffer());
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
