import { afterEach, expect, test } from 'vitest';
import { FakeApi, type FakeApiOptions } from '../../src/fake-api/server.ts';

const READ = { name: 'Read', input_schema: { properties: { file_path: {}, offset: {} }, required: ['file_path'] } };
const nonce = 'abcdef0123456789', prompt = `Run fixture probe ${nonce}`;
let api: FakeApi, url: string;
const start = async (o: Partial<FakeApiOptions> = {}) => {
  api = new FakeApi({ nonce, prompt, markers: ['MARK'], steps: [{ tool: 'Read', path: 'x', input: { file_path: '/x' } }], ...o });
  url = await api.start();
};
afterEach(() => api.stop());
const post = (body: unknown, path = '/v1/messages?beta=true') => fetch(url + path, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });
const req = (extra: object[] = [], o: object = {}) => ({ model: 'm', stream: false, tools: [READ], messages: [{ role: 'user', content: prompt }, ...extra], ...o });
const result = (id: string, o: object = {}) => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'MARK', ...o }] });
const codes = () => api.state.diagnostics.map(d => d.code);

test('plain JSON round trip', async () => {
  await start();
  const a = await (await post(req())).json();
  expect(a).toMatchObject({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'Read', input: { file_path: '/x' } }] });
  const b = await (await post(req([{ role: 'assistant', content: a.content }, result(a.content[0].id)]))).json();
  expect(b.stop_reason).toBe('end_turn');
  api.finish();
  expect(codes()).toEqual([]);
  expect(api.state.calls[0]).toMatchObject({ resultReceived: true, isError: false, markersInResult: ['MARK'] });
  // The marker arrived only in a tool result, so it must not count as context.
  expect(api.state.requests[1]!.markers).toEqual([]);
});

test('streaming splits the tool input and ends properly', async () => {
  await start();
  const text = await (await post(req([], { stream: true }))).text();
  const events = text.trim().split('\n\n').map(e => JSON.parse(e.split('\ndata: ')[1]!));
  expect(events.map(e => e.type)).toEqual(['message_start', 'content_block_start', 'content_block_delta', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop']);
  expect(JSON.parse(events[2].delta.partial_json + events[3].delta.partial_json)).toEqual({ file_path: '/x' });
});

test('unknown routes, bodies and strangers are compatibility errors', async () => {
  await start();
  expect((await post({}, '/v1/messages/count_tokens')).status).toBe(404);
  expect((await fetch(url + '/')).status).toBe(404);
  expect((await post('{bad')).status).toBe(400);
  await post({ model: 'm', messages: [{ role: 'user', content: 'title please' }] });
  expect(codes()).toEqual(['UNKNOWN_ROUTE', 'UNKNOWN_ROUTE', 'BAD_REQUEST', 'UNEXPECTED_REQUEST']);
});

test('an oversized body is refused', async () => {
  await start();
  await expect(post('x'.repeat(9 * 1024 * 1024))).rejects.toThrow();
  expect(codes()).toContain('BODY_TOO_LARGE');
});

test('missing, wrong and duplicate results never count', async () => {
  for (const reply of [[], [result('toolu_other')], [result(`toolu_${nonce}1`), result(`toolu_${nonce}1`)]]) {
    await start();
    await post(req()); await post(req(reply));
    expect(codes()).toContain('RESULT_UNMATCHED');
    expect(api.state.calls[0]!.resultReceived).toBe(false);
    if (reply.length < 2) await api.stop();
  }
});

test('a changed schema or a hidden tool stops the script', async () => {
  await start();
  await post(req([], { tools: [{ name: 'Read', input_schema: { properties: { file_path: {}, why: {} }, required: ['file_path', 'why'] } }] }));
  expect(codes()).toEqual(['SCHEMA_CHANGED']);
  await api.stop(); await start();
  await post(req([], { tools: [] }));
  expect(api.state.calls[0]).toMatchObject({ advertised: false, issued: false });
});
