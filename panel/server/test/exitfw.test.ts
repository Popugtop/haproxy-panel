import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema } from '../src/db/index.js';
import { syncAllExits, rulesFor } from '../src/lib/exitfw.js';
import { FakeAgent, makeHarness, Session, until, type Harness } from './harness.js';

let h: Harness;
const agents: FakeAgent[] = [];
const rulesOf = (a: FakeAgent) => (a.messages.filter((m) => m.t === 'cmd' && m.op === 'sync_allow').at(-1)?.args.rules ?? []) as { ip: string; port: number }[];
const keyOf = (r: { ip: string; port: number }) => `${r.ip}:${r.port}`;

beforeAll(async () => {
  h = await makeHarness();
}, 60_000);
afterAll(async () => {
  agents.forEach((a) => a.close());
  await h.close();
});

describe('агент на сервере-выходе: порт открывается всем мостам', () => {
  let exitId: string;
  let exitNodeId: string;
  let exitKey: string;
  let token: string;

  it('мосты уже есть; выход создан; агент выхода подключается — получает ВСЕ существующие мосты', async () => {
    await h.makeNode('Aeza', { ip: '45.88.176.156' });
    await h.makeNode('Beget', { ip: '31.129.103.45' });
    await h.makeNode('Без IP', { ip: null });
    const e1 = await h.admin.req('POST', '/api/exits', { name: 'Швеция', host: '203.0.113.50', port: 7444 });
    const e2 = await h.admin.req('POST', '/api/exits', { name: 'Швеция 2', host: '203.0.113.50', port: 7443 });
    exitId = e1.json.exit.id;

    const enr = await h.admin.req('POST', `/api/exits/${exitId}/agent`, {});
    expect(enr.status).toBe(201);
    token = enr.json.enrollment.token;
    expect(enr.json.enrollment.command).toMatch(/bash -s -- enr_\S+ --exit$/);
    // второй выход на том же сервере использует тот же агент
    const enr2 = await h.admin.req('POST', `/api/exits/${e2.json.exit.id}/agent`, {});
    expect(enr2.status).toBe(201);
    token = enr2.json.enrollment.token; // токен перевыпущен, действует последний
    const list = (await h.admin.req('GET', '/api/exits')).json.exits;
    exitNodeId = list.find((x: any) => x.id === exitId).agent.nodeId;
    expect(list.find((x: any) => x.id === e2.json.exit.id).agent.nodeId).toBe(exitNodeId);
    expect(list.find((x: any) => x.id === exitId).agent.status).toBe('pending');

    // регистрация по токену, как у настоящего агента
    const reg = await fetch(h.base + '/api/agent/enroll', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, protocol: 1, agentVersion: '0.3.0', hostname: 'se-exit' }) });
    expect(reg.status).toBe(200);
    exitKey = ((await reg.json()) as { key: string }).key;
    const ag = await FakeAgent.connect(h.base, exitKey);
    agents.push(ag);
    ag.handlers.sync_allow = (cmd: any) => ({ ok: true, data: { firewall: 'ufw', added: cmd.args.rules.length, removed: 0, total: cmd.args.rules.length } });

    await until(() => ag.messages.some((m) => m.t === 'cmd' && m.op === 'sync_allow'));
    // оба порта выходов × оба моста с IP; мост без IP пропущен, сам сервер-выход мостом не считается
    expect(rulesOf(ag).map(keyOf).sort()).toEqual(['31.129.103.45:7443', '31.129.103.45:7444', '45.88.176.156:7443', '45.88.176.156:7444']);
    // первый вызов пришёл раньше, чем тест поставил обработчик, поэтому агент ответил «не поддерживается»: пересчитываем вручную
    await h.admin.req('POST', `/api/exits/${exitId}/firewall/sync`, {});
  });

  it('статус «правила актуальны» виден в списке выходов', async () => {
    await until(async () => (await h.admin.req('GET', '/api/exits')).json.exits.find((x: any) => x.id === exitId).agent.firewall?.ok === true);
    const a = (await h.admin.req('GET', '/api/exits')).json.exits.find((x: any) => x.id === exitId).agent;
    expect(a.status).toBe('online');
    expect(a.firewall).toMatchObject({ ok: true, firewall: 'ufw', total: 4 });
  });

  it('новый мост сразу открывается на выходе; смена IP и удаление моста обновляют правила', { timeout: 30_000 }, async () => {
    const ag = agents[0]!;
    const before = ag.messages.filter((m) => m.op === 'sync_allow').length;
    const created = await h.admin.req('POST', '/api/nodes', { name: 'Новый мост', ip: '198.51.100.77' });
    expect(created.status).toBe(201);
    await until(() => ag.messages.filter((m) => m.op === 'sync_allow').length > before, 8000);
    expect(rulesOf(ag).map(keyOf)).toContain('198.51.100.77:7444');
    expect(rulesOf(ag).map(keyOf)).toContain('198.51.100.77:7443');

    const nid = created.json.node.id;
    await h.admin.req('PATCH', `/api/nodes/${nid}`, { ip: '198.51.100.78' });
    await until(() => rulesOf(ag).map(keyOf).includes('198.51.100.78:7444'), 8000);
    expect(rulesOf(ag).map(keyOf)).not.toContain('198.51.100.77:7444'); // старый адрес больше не открыт

    await h.admin.req('DELETE', `/api/nodes/${nid}`);
    await until(() => !rulesOf(ag).map(keyOf).includes('198.51.100.78:7444'), 8000);
  });

  it('агент выхода не попадает в списки мостов', async () => {
    const nodes = (await h.admin.req('GET', '/api/nodes')).json.nodes.map((n: any) => n.name);
    expect(nodes).not.toContain('Выход · Швеция');
    expect(nodes).toContain('Aeza');
    const pending = (await h.admin.req('GET', '/api/config/pending')).json.nodes.map((n: any) => n.nodeName);
    expect(pending).not.toContain('Выход · Швеция');
    // маршрут нельзя привязать к серверу-выходу
    const exits = (await h.admin.req('GET', '/api/exits')).json.exits;
    const r = await h.admin.req('POST', '/api/routes', { name: 'X', slug: 'xx', snis: ['xx.example.com'], exitIds: [exits[0].id], nodeIds: [exitNodeId] });
    expect(r.status).toBe(400);
  });

  it('ручной пересчёт и ошибка агента попадают в статус; без агента — понятная ошибка', async () => {
    const ag = agents[0]!;
    ag.handlers.sync_allow = () => ({ ok: false, error: 'ufw allow: boom' });
    const r = await h.admin.req('POST', `/api/exits/${exitId}/firewall/sync`, {});
    expect(r.json.firewall).toMatchObject({ ok: false, error: 'ufw allow: boom' });
    ag.handlers.sync_allow = (cmd: any) => ({ ok: true, data: { firewall: 'none', added: 0, removed: 0, total: cmd.args.rules.length, note: 'ufw выключен' } });
    expect((await h.admin.req('POST', `/api/exits/${exitId}/firewall/sync`, {})).json.firewall).toMatchObject({ ok: true, firewall: 'none', note: 'ufw выключен' });
    const lone = (await h.admin.req('POST', '/api/exits', { name: 'Одинокий', host: '203.0.113.99', port: 443 })).json.exit;
    expect((await h.admin.req('POST', `/api/exits/${lone.id}/firewall/sync`, {})).status).toBe(409);
    expect((await new Session(h.base).req('POST', `/api/exits/${lone.id}/agent`, {})).status).toBe(401);
  });

  it('удаление всех выходов сервера удаляет и его агента; rulesFor без выходов даёт пустой список', async () => {
    const exits = (await h.admin.req('GET', '/api/exits')).json.exits.filter((x: any) => x.agent?.nodeId === exitNodeId);
    for (const e of exits) expect((await h.admin.req('DELETE', `/api/exits/${e.id}`)).status).toBe(200);
    expect(await h.ctx.db.select().from(schema.nodes).where(eq(schema.nodes.id, exitNodeId))).toHaveLength(0);
    expect((await rulesFor(h.ctx.db, exitNodeId)).rules).toEqual([]);
    await syncAllExits(h.ctx); // без выходных нод — просто ничего не делает
  });
});
