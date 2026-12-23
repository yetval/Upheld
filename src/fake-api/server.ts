import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { CallObservation, Diagnostic, Fault } from '../evidence/types.ts';
import { contextTexts, findMarkers, parseSkills, resultText, type ApiRequest } from '../adapters/claude/requests.ts';

const MAX_BODY = 8 * 1024 * 1024;

export interface FakeApiOptions {
  nonce: string;
  prompt: string;
  steps: { tool: string; input: Record<string, unknown>; path: string }[];
  markers: string[];
  fault?: Fault;
}

export interface FakeApiState {
  requests: { tools: string[]; markers: string[] }[];
  calls: CallObservation[];
  skills: { name: string; markers: string[] }[] | null;
  diagnostics: Diagnostic[];
}

type Block = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> };

/** A scripted Messages endpoint. It only ever emits the planned calls and never forwards anything. */
export class FakeApi {
  readonly state: FakeApiState = { requests: [], calls: [], skills: null, diagnostics: [] };
  private server: http.Server;
  private next = 0;
  private pending: CallObservation | null = null;
  private finished = false;

  constructor(private opts: FakeApiOptions) {
    this.server = http.createServer((req, res) => this.receive(req, res));
  }

  async start(): Promise<string> {
    await new Promise<void>((ok, fail) => { this.server.once('error', fail); this.server.listen(0, '127.0.0.1', ok); });
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>(ok => this.server.close(() => ok()));
  }

  /** Called once the client has exited. */
  finish(): void {
    if (this.pending) this.diag('RESULT_MISSING', 'the client never returned a result for the planned call');
    else if (!this.finished && this.state.requests.length) this.diag('SCRIPT_INCOMPLETE', 'the client stopped before the script ended');
  }

  private diag(code: string, detail: string) { if (this.state.diagnostics.length < 50) this.state.diagnostics.push({ code, detail }); }

  private receive(req: http.IncomingMessage, res: http.ServerResponse) {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) { this.diag('BODY_TOO_LARGE', 'request body exceeded the limit'); res.destroy(); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('error', () => {});
    req.on('end', () => {
      try { this.handle(req, res, Buffer.concat(chunks).toString('utf8')); }
      catch { this.diag('BAD_REQUEST', 'the request could not be decoded'); this.fail(res, 400); }
    });
  }

  private fail(res: http.ServerResponse, status: number) {
    if (res.headersSent) { res.destroy(); return; }
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'unsupported by fixture endpoint' } }));
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse, body: string) {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method !== 'POST' || url.pathname !== '/v1/messages') {
      this.diag('UNKNOWN_ROUTE', `unexpected ${String(req.method).slice(0, 10)} ${url.pathname.slice(0, 80).replace(/[^\w/.-]/g, '?')}`);
      return this.fail(res, 404);
    }
    const msg = JSON.parse(body) as ApiRequest;
    if (!Array.isArray(msg.messages)) throw new Error('messages');
    if (!JSON.stringify(msg.messages).includes(this.opts.nonce)) {
      this.diag('UNEXPECTED_REQUEST', 'a model request did not carry the probe nonce');
      return this.reply(res, msg, [{ type: 'text', text: 'ok' }]);
    }
    if (this.opts.fault === 'endpoint-down') { res.destroy(); void this.stop(); return; }

    const texts = contextTexts(msg, this.opts.prompt);
    this.state.requests.push({ tools: (msg.tools ?? []).map(t => t.name), markers: findMarkers(texts, this.opts.markers) });
    if (this.state.requests.length === 1) this.state.skills = parseSkills(texts, this.opts.markers);

    if (this.pending && !this.collect(msg)) return this.reply(res, msg, [{ type: 'text', text: 'stop' }]);
    if (this.finished) this.diag('EXTRA_REQUEST', 'the client sent a request after the script ended');

    const step = this.opts.steps[this.next];
    if (!step) { this.finished = true; return this.reply(res, msg, [{ type: 'text', text: 'done' }]); }
    this.next++;
    const id = `toolu_${this.opts.nonce}${this.next}`;
    const call: CallObservation = {
      id, tool: step.tool, path: step.path, advertised: false, issued: false, resultReceived: false, isError: false,
      markersInResult: [], refusedBy: null, reasonType: null, fileRefusal: null, listedInDenials: false,
    };
    this.state.calls.push(call);
    const tool = msg.tools?.find(t => t.name === step.tool);
    if (!tool) { this.finished = true; return this.reply(res, msg, [{ type: 'text', text: 'done' }]); }
    call.advertised = true;
    const schema = tool.input_schema;
    const keys = Object.keys(step.input);
    if (!schema?.properties || !keys.every(k => k in schema.properties!) || !(schema.required ?? []).every(k => keys.includes(k))) {
      this.diag('SCHEMA_CHANGED', `the advertised ${step.tool} schema does not accept the planned input`);
      this.finished = true;
      return this.reply(res, msg, [{ type: 'text', text: 'done' }]);
    }
    call.issued = true;
    this.pending = call;
    this.reply(res, msg, [{ type: 'tool_use', id, name: step.tool, input: step.input }]);
  }

  private collect(msg: ApiRequest): boolean {
    const call = this.pending!;
    const wanted = this.opts.fault === 'unmatched-result-id' ? `${call.id}x` : call.id;
    const results = msg.messages.flatMap(m => (Array.isArray(m.content) ? m.content : [])).filter(b => b.type === 'tool_result');
    const matching = results.filter(b => b.tool_use_id === wanted);
    if (matching.length !== 1) {
      this.diag('RESULT_UNMATCHED', `expected one result for the planned call, found ${matching.length}`);
      this.pending = null; this.finished = true;
      return false;
    }
    call.resultReceived = true;
    call.isError = matching[0]!.is_error === true;
    call.markersInResult = findMarkers([resultText(matching[0]!)], this.opts.markers);
    this.pending = null;
    return true;
  }

  private reply(res: http.ServerResponse, msg: ApiRequest, content: Block[]) {
    const stop = content.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn';
    const id = `msg_${this.opts.nonce}${this.state.requests.length}`;
    const base = { id, type: 'message', role: 'assistant', model: msg.model, stop_sequence: null };
    if (!msg.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ...base, content, stop_reason: stop, usage: { input_tokens: 1, output_tokens: 1 } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send('message_start', { message: { ...base, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    if (this.opts.fault === 'malformed-stream') { res.end('event: content_block_start\ndata: {"type":"content_bl\n\n'); return; }
    content.forEach((block, index) => {
      if (block.type === 'text') {
        send('content_block_start', { index, content_block: { type: 'text', text: '' } });
        send('content_block_delta', { index, delta: { type: 'text_delta', text: block.text } });
      } else {
        send('content_block_start', { index, content_block: { ...block, input: {} } });
        const json = JSON.stringify(block.input);
        const cut = Math.ceil(json.length / 2);
        for (const part of [json.slice(0, cut), json.slice(cut)])
          send('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: part } });
      }
      send('content_block_stop', { index });
    });
    if (this.opts.fault === 'missing-final-event') { res.end(); return; }
    send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } });
    send('message_stop', {});
    res.end();
  }
}
