import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { Readable } from 'node:stream';
import sharp from 'sharp';

/**
 * In-process stand-in for ComfyUI's HTTP + WebSocket API, enough to exercise the
 * provider without installing ComfyUI or any model. It "renders" by inverting
 * the uploaded image at the requested size.
 */
export interface FakeComfyOptions {
  steps?: number;
  stepMs?: number;
  webSocket?: boolean;
  /** 'validation' rejects /prompt with node_errors; 'execution' fails mid-run. */
  fail?: 'validation' | 'execution';
  checkpoints?: string[];
  controlnets?: string[];
  /** Accept prompts but never run or report them, as if ComfyUI restarted. */
  forget?: boolean;
  /** Drop the connection on this many /history requests first. */
  historyResets?: number;
  /** Node types to report as unavailable. */
  missingNodes?: string[];
  argv?: string[];
  vramTotalMb?: number;
  ramFreeMb?: number;
}

interface PromptState {
  id: string;
  clientId: string;
  workflow: Record<string, { class_type: string; inputs: Record<string, any> }>;
  interrupted: boolean;
  running: boolean;
  epoch: number;
}

export interface FakeComfy {
  url: string;
  uploads: Map<string, Buffer>;
  prompts: PromptState[];
  interrupts: unknown[];
  deletes: unknown[];
  frees: unknown[];
  /** Stops listening for downMs, forgetting all prompts, then comes back on the same port. */
  restart(downMs: number): Promise<void>;
  close(): Promise<void>;
}

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function wsFrame(payload: Buffer, opcode = 0x1): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) header = Buffer.from([0x80 | opcode, len]);
  else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

export async function startFakeComfy(opts: FakeComfyOptions = {}): Promise<FakeComfy> {
  const steps = opts.steps ?? 4;
  const stepMs = opts.stepMs ?? 10;
  const checkpoints = opts.checkpoints ?? ['v1-5-pruned-emaonly-fp16.safetensors', 'sd-v1-5-inpainting.ckpt'];
  const controlnets = opts.controlnets ?? ['control_v11p_sd15_lineart_fp16.safetensors'];
  const uploads = new Map<string, Buffer>();
  const outputs = new Map<string, Buffer>();
  const history = new Map<string, unknown>();
  const prompts: PromptState[] = [];
  const interrupts: unknown[] = [];
  const deletes: unknown[] = [];
  const frees: unknown[] = [];
  let historyResets = opts.historyResets ?? 0;
  /** Bumped on restart; work from an older epoch is silently dropped, like a killed process. */
  let epoch = 0;
  const sockets = new Map<string, Set<Duplex>>();
  const allSockets = new Set<Duplex>();

  const send = (clientId: string, msg: unknown) => {
    for (const s of sockets.get(clientId) ?? []) s.write(wsFrame(Buffer.from(JSON.stringify(msg))));
  };

  async function run(p: PromptState) {
    p.running = true;
    try {
      await execute(p);
    } finally {
      p.running = false;
    }
  }

  async function execute(p: PromptState) {
    send(p.clientId, { type: 'execution_start', data: { prompt_id: p.id } });
    for (let i = 1; i <= steps; i++) {
      await new Promise((r) => setTimeout(r, stepMs));
      if (p.epoch !== epoch) return;
      if (p.interrupted) {
        send(p.clientId, { type: 'execution_interrupted', data: { prompt_id: p.id } });
        history.set(p.id, { outputs: {}, status: { status_str: 'error', completed: false, messages: [['execution_interrupted', { prompt_id: p.id }]] } });
        return;
      }
      if (opts.fail === 'execution' && i === 2) {
        const data = { prompt_id: p.id, node_id: '9', exception_message: 'CUDA out of memory. Tried to allocate 512 MiB' };
        send(p.clientId, { type: 'execution_error', data });
        history.set(p.id, { outputs: {}, status: { status_str: 'error', completed: false, messages: [['execution_error', data]] } });
        return;
      }
      send(p.clientId, { type: 'progress', data: { value: i, max: steps, prompt_id: p.id, node: '9' } });
      for (const s of sockets.get(p.clientId) ?? []) s.write(wsFrame(Buffer.from([1, 2, 3, 4]), 0x2)); // preview frame
    }
    const nodes = Object.entries(p.workflow);
    const load = nodes.find(([, n]) => n.class_type === 'LoadImage')![1];
    const latent = nodes.find(([, n]) => n.class_type === 'EmptyLatentImage' || n.class_type === 'EmptyImage')?.[1];
    const [saveId] = nodes.find(([, n]) => n.class_type === 'SaveImage')!;
    const source = uploads.get(load.inputs.image)!;
    const meta = await sharp(source).metadata();
    const width = latent?.inputs.width ?? meta.width;
    const height = latent?.inputs.height ?? meta.height;
    if (p.epoch !== epoch) return;
    const filename = `out_${p.id}.png`;
    outputs.set(filename, await sharp(source).negate({ alpha: false }).resize(width, height, { fit: 'fill' }).png().toBuffer());
    history.set(p.id, {
      prompt: [0, p.id, p.workflow, {}, [saveId]],
      outputs: { [saveId]: { images: [{ filename, subfolder: 'sketchforge', type: 'output' }] } },
      status: { status_str: 'success', completed: true, messages: [] },
    });
    send(p.clientId, { type: 'executing', data: { node: null, prompt_id: p.id } });
  }

  const reply = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://fake');
    const readJson = async () => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      return JSON.parse(Buffer.concat(chunks).toString() || '{}');
    };
    try {
      if (req.method === 'GET' && url.pathname === '/system_stats')
        return reply(res, 200, {
          system: {
            comfyui_version: '0.3.fake',
            os: 'nt',
            python_version: '3.12.0',
            argv: opts.argv ?? ['main.py', '--lowvram'],
            ram_total: 12 * 1024 ** 3,
            ram_free: (opts.ramFreeMb ?? 6144) * 1024 ** 2,
          },
          devices: [
            { name: 'cuda:0 NVIDIA GeForce RTX 2050', type: 'cuda', vram_total: (opts.vramTotalMb ?? 4096) * 1024 ** 2, vram_free: 3 * 1024 ** 3 },
          ],
        });
      if (req.method === 'GET' && url.pathname === '/object_info/CheckpointLoaderSimple')
        return reply(res, 200, { CheckpointLoaderSimple: { input: { required: { ckpt_name: [checkpoints] } } } });
      if (req.method === 'GET' && url.pathname === '/object_info/ControlNetLoader')
        return reply(res, 200, { ControlNetLoader: { input: { required: { control_net_name: [controlnets] } } } });
      if (req.method === 'GET' && url.pathname.startsWith('/object_info/')) {
        const name = decodeURIComponent(url.pathname.slice('/object_info/'.length));
        return reply(res, 200, (opts.missingNodes ?? []).includes(name) ? {} : { [name]: { input: { required: {} } } });
      }
      if (req.method === 'GET' && url.pathname === '/queue') {
        const visible = opts.forget ? [] : prompts;
        return reply(res, 200, {
          queue_running: visible.filter((p) => p.running).map((p, i) => [i, p.id, {}, {}, []]),
          queue_pending: [],
        });
      }
      if (req.method === 'POST' && url.pathname === '/free') {
        frees.push(await readJson());
        return reply(res, 200, {});
      }
      if (req.method === 'POST' && url.pathname === '/upload/image') {
        const form = await new Request('http://fake/upload', {
          method: 'POST',
          headers: req.headers as Record<string, string>,
          body: Readable.toWeb(req) as ReadableStream,
          duplex: 'half',
        } as RequestInit).formData();
        const file = form.get('image') as File;
        const subfolder = String(form.get('subfolder') ?? '');
        uploads.set(subfolder ? `${subfolder}/${file.name}` : file.name, Buffer.from(await file.arrayBuffer()));
        return reply(res, 200, { name: file.name, subfolder, type: 'input' });
      }
      if (req.method === 'POST' && url.pathname === '/prompt') {
        const body = await readJson();
        if (opts.fail === 'validation')
          return reply(res, 400, {
            error: { type: 'prompt_outputs_failed_validation', message: 'Prompt outputs failed validation' },
            node_errors: { '1': { errors: [{ message: 'Value not in list', details: 'ckpt_name: missing.safetensors' }] } },
          });
        for (const node of Object.values(body.prompt as PromptState['workflow']))
          if ((node.class_type === 'LoadImage' || node.class_type === 'LoadImageMask') && !uploads.has(node.inputs.image))
            return reply(res, 400, { error: { message: `Invalid image file: ${node.inputs.image}` }, node_errors: {} });
        const p: PromptState = { id: randomUUID(), clientId: body.client_id, workflow: body.prompt, interrupted: false, running: false, epoch };
        prompts.push(p);
        if (!opts.forget) void run(p);
        return reply(res, 200, { prompt_id: p.id, number: prompts.length, node_errors: {} });
      }
      if (req.method === 'GET' && url.pathname.startsWith('/history/')) {
        if (historyResets > 0) {
          historyResets--;
          req.socket.destroy();
          return;
        }
        const id = decodeURIComponent(url.pathname.slice('/history/'.length));
        return reply(res, 200, history.has(id) ? { [id]: history.get(id) } : {});
      }
      if (req.method === 'GET' && url.pathname === '/view') {
        const data = outputs.get(url.searchParams.get('filename') ?? '');
        if (!data) return reply(res, 404, {});
        res.writeHead(200, { 'Content-Type': 'image/png' }).end(data);
        return;
      }
      if (req.method === 'POST' && url.pathname === '/interrupt') {
        const body = await readJson();
        interrupts.push(body);
        for (const p of prompts) if (!body.prompt_id || p.id === body.prompt_id) p.interrupted = true;
        return reply(res, 200, {});
      }
      if (req.method === 'POST' && url.pathname === '/queue') {
        deletes.push(await readJson());
        return reply(res, 200, {});
      }
      reply(res, 404, {});
    } catch (err) {
      reply(res, 500, { error: String(err) });
    }
  });

  server.on('upgrade', (req, socket) => {
    const url = new URL(req.url!, 'http://fake');
    if (opts.webSocket === false || url.pathname !== '/ws') {
      socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
      return;
    }
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}${WS_GUID}`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const clientId = url.searchParams.get('clientId') ?? '';
    let set = sockets.get(clientId);
    if (!set) sockets.set(clientId, (set = new Set()));
    set.add(socket);
    allSockets.add(socket);
    socket.write(wsFrame(Buffer.from(JSON.stringify({ type: 'status', data: { status: { exec_info: { queue_remaining: 0 } }, sid: clientId } }))));
    socket.on('data', (buf: Buffer) => {
      if ((buf[0]! & 0x0f) === 0x8) socket.end(wsFrame(Buffer.alloc(0), 0x8));
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      set.delete(socket);
      allSockets.delete(socket);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const stop = async () => {
    for (const s of allSockets) s.destroy();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return {
    url: `http://127.0.0.1:${port}`,
    uploads,
    prompts,
    interrupts,
    deletes,
    frees,
    async restart(downMs) {
      await stop();
      epoch++;
      history.clear();
      prompts.length = 0;
      await new Promise((r) => setTimeout(r, downMs));
      await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', () => resolve()));
    },
    close: stop,
  };
}
