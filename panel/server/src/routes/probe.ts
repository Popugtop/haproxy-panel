import { ProbeDataSchema } from '@popug/protocol';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { isIP } from 'node:net';
import { z } from 'zod';
import type { Ctx } from '../app.js';
import { schema } from '../db/index.js';
import { HttpError, parse, requireAuth } from '../lib/http.js';

const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i;
const Body = z.object({
  host: z.string().trim().min(1).max(255).refine((h) => isIP(h) !== 0 || HOST_RE.test(h), 'Адрес: IP или имя хоста без пробелов'),
  port: z.number().int().min(1).max(65535),
  sni: z.string().trim().toLowerCase().min(1).max(253).regex(/^[a-z0-9._-]+$/, 'SNI: латиница, цифры, точки и дефисы'),
  /** Выход ждёт PROXY protocol v2 (как у маршрута): без заголовка он может не ответить на рукопожатие. */
  proxy: z.boolean().default(false),
  nodeIds: z.array(z.string().uuid()).min(1, 'Выберите хотя бы одну ноду').max(30),
});

export interface ProbeRow {
  nodeId: string;
  nodeName: string;
  /** ok — рукопожатие прошло; fail — не прошло; skip — не проверялось (офлайн, старый агент). */
  state: 'ok' | 'fail' | 'skip';
  ms: number | null;
  error: string | null;
}

export function probeRoutes(app: FastifyInstance, ctx: Ctx): void {
  const { db, registry } = ctx;

  /**
   * Разовая проверка «доходит ли нода до host:port с таким SNI» с каждой из выбранных нод. Нужна, чтобы до добавления
   * сервера в маршрут понять, с каких мостов он доступен.
   */
  app.post('/api/probe', { preHandler: requireAuth, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const b = parse(Body, req.body);
    const nodes = await db.select({ id: schema.nodes.id, name: schema.nodes.name }).from(schema.nodes).where(inArray(schema.nodes.id, b.nodeIds));
    if (nodes.length === 0) throw new HttpError(404, 'not_found', 'Ноды не найдены');
    const rows = await Promise.all(
      nodes.map(async (n): Promise<ProbeRow> => {
        const base = { nodeId: n.id, nodeName: n.name };
        if (!registry.isOnline(n.id)) return { ...base, state: 'skip', ms: null, error: 'нода не на связи' };
        if (!registry.supports(n.id, 'probe_exit')) return { ...base, state: 'skip', ms: null, error: 'агент старый: обновите его, чтобы он умел проверять' };
        const r = await registry.send(n.id, 'probe_exit', { args: { host: b.host, port: b.port, sni: b.sni, proxy: b.proxy }, timeoutMs: 20_000 });
        const d = ProbeDataSchema.safeParse(r.data);
        if (!r.ok || !d.success) return { ...base, state: 'fail', ms: null, error: r.error ?? 'некорректный ответ агента' };
        return d.data.ok ? { ...base, state: 'ok', ms: d.data.ms, error: null } : { ...base, state: 'fail', ms: null, error: d.data.error ?? 'не удалось' };
      }),
    );
    rows.sort((a, c) => a.nodeName.localeCompare(c.nodeName, 'ru'));
    return { host: b.host, port: b.port, sni: b.sni, results: rows };
  });
}
