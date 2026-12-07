import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeAgent, makeHarness, Session, type Harness } from './harness.js';

let h: Harness;
let a: { id: string; key: string };
let b: { id: string; key: string };
let old: { id: string; key: string };
let off: { id: string; key: string };
let agA: FakeAgent;
let agB: FakeAgent;
let agOld: FakeAgent;
const seen: unknown[] = [];

beforeAll(async () => {
  h = await makeHarness();
  a = await h.makeNode('Aeza');
  b = await h.makeNode('Beget');
  old = await h.makeNode('Старый');
  off = await h.makeNode('Офлайн');
  agA = await FakeAgent.connect(h.base, a.key);
  agB = await FakeAgent.connect(h.base, b.key);
  agOld = await FakeAgent.connect(h.base, old.key, { ops: ['ping', 'get_config'] });
  agA.handlers.probe_exit = (cmd: { args: unknown }) => (seen.push(cmd.args), { ok: true, data: { ok: true, ms: 42.5, error: null } });
  agB.handlers.probe_exit = () => ({ ok: true, data: { ok: false, ms: null, error: 'TLS: handshake timeout' } });
}, 60_000);
afterAll(async () => {
  [agA, agB, agOld].forEach((x) => x.close());
  await h.close();
});

const probe = (body: unknown) => h.admin.req('POST', '/api/probe', body);

describe('проверка адреса с выбранных нод', () => {
  it('собирает результаты по каждой ноде: успех, провал, старый агент, офлайн', async () => {
    const r = await probe({ host: '203.0.113.21', port: 7444, sni: 'DE.popug.cloud', proxy: true, nodeIds: [a.id, b.id, old.id, off.id] });
    expect(r.status).toBe(200);
    const by = Object.fromEntries(r.json.results.map((x: any) => [x.nodeName, x]));
    expect(by['Aeza']).toMatchObject({ state: 'ok', ms: 42.5, error: null });
    expect(by['Beget']).toMatchObject({ state: 'fail', error: 'TLS: handshake timeout' });
    expect(by['Старый']).toMatchObject({ state: 'skip' });
    expect(by['Старый'].error).toMatch(/обновите/);
    expect(by['Офлайн']).toMatchObject({ state: 'skip', error: 'нода не на связи' });
    // агент получил ровно проверенные аргументы, SNI в нижнем регистре
    expect(seen[0]).toEqual({ host: '203.0.113.21', port: 7444, sni: 'de.popug.cloud', proxy: true });
  });

  it('отклоняет мусор вместо передачи его агентам', async () => {
    for (const body of [
      { host: '1.1.1.1; rm -rf /', port: 443, sni: 'x.example.com', nodeIds: [a.id] },
      { host: '1.1.1.1', port: 0, sni: 'x.example.com', nodeIds: [a.id] },
      { host: '1.1.1.1', port: 443, sni: 'x y', nodeIds: [a.id] },
      { host: '1.1.1.1', port: 443, sni: 'x.example.com', nodeIds: [] },
      { host: '1.1.1.1', port: 443, sni: 'x.example.com', nodeIds: ['не-uuid'] },
    ]) expect((await probe(body)).status, JSON.stringify(body)).toBe(400);
  });

  it('требует входа', async () => {
    const r = await new Session(h.base).req('POST', '/api/probe', { host: '1.1.1.1', port: 443, sni: 'x.example.com', nodeIds: [a.id] });
    expect(r.status).toBe(401);
  });
});
