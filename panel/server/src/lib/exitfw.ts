import { SyncAllowDataSchema } from '@popug/protocol';
import { and, eq } from 'drizzle-orm';
import { isIP } from 'node:net';
import type { Ctx } from '../app.js';
import { schema, type DB } from '../db/index.js';

/**
 * Фаервол серверов-выходов. Политика простая: каждому мосту открыт порт каждого выхода на этом сервере. Список зависит
 * только от мостов, а не от маршрутов: добавили мост — он сразу открыт на всех выходах, удалили — правило уходит.
 */

export interface ExitFwStatus {
  at: number;
  ok: boolean;
  /** ufw — правила синхронизированы; none — фаервола нет или он выключен. */
  firewall: 'ufw' | 'none' | null;
  added: number;
  removed: number;
  total: number;
  note: string | null;
  error: string | null;
}

const statuses = new Map<string, ExitFwStatus>();
export const fwStatus = (nodeId: string): ExitFwStatus | null => statuses.get(nodeId) ?? null;

export interface Rule {
  ip: string;
  port: number;
}

/** Что должно быть открыто на сервере-выходе: все IP мостов × все порты выходов, которые на нём стоят. */
export async function rulesFor(db: DB, exitNodeId: string): Promise<{ rules: Rule[]; ports: number[]; bridges: { name: string; ip: string }[]; noIp: string[] }> {
  const ports = [...new Set((await db.select({ port: schema.exits.port }).from(schema.exits).where(eq(schema.exits.agentNodeId, exitNodeId))).map((e) => e.port))].sort((a, b) => a - b);
  const nodes = await db.select({ name: schema.nodes.name, ip: schema.nodes.ip }).from(schema.nodes).where(and(eq(schema.nodes.role, 'bridge'))).orderBy(schema.nodes.name);
  const bridges: { name: string; ip: string }[] = [];
  const noIp: string[] = [];
  const seen = new Set<string>();
  for (const n of nodes) {
    const ip = n.ip?.trim() ?? '';
    if (isIP(ip) === 0) noIp.push(n.name);
    else if (!seen.has(ip)) {
      seen.add(ip);
      bridges.push({ name: n.name, ip });
    }
  }
  return { rules: ports.flatMap((port) => bridges.map((b) => ({ ip: b.ip, port }))), ports, bridges, noIp };
}

const record = (nodeId: string, s: Omit<ExitFwStatus, 'at'>): ExitFwStatus => {
  const full = { ...s, at: Date.now() };
  statuses.set(nodeId, full);
  return full;
};

/** Отправляет агенту сервера-выхода актуальный список. Не бросает: результат (и ошибка) — в статусе. */
export async function syncExit(ctx: Ctx, nodeId: string): Promise<ExitFwStatus> {
  const fail = (error: string) => record(nodeId, { ok: false, firewall: null, added: 0, removed: 0, total: 0, note: null, error });
  if (!ctx.registry.isOnline(nodeId)) return fail('агент выхода не на связи');
  if (!ctx.registry.supports(nodeId, 'sync_allow')) return fail('агент старый и не умеет управлять фаерволом: обновите его');
  const { rules } = await rulesFor(ctx.db, nodeId);
  const r = await ctx.registry.send(nodeId, 'sync_allow', { args: { rules }, timeoutMs: 60_000 });
  const d = SyncAllowDataSchema.safeParse(r.data);
  if (!r.ok || !d.success) return fail(r.error ?? 'некорректный ответ агента');
  return record(nodeId, { ok: true, firewall: d.data.firewall, added: d.data.added, removed: d.data.removed, total: d.data.total, note: d.data.note ?? null, error: null });
}

export async function syncAllExits(ctx: Ctx): Promise<void> {
  const nodes = await ctx.db.select({ id: schema.nodes.id }).from(schema.nodes).where(eq(schema.nodes.role, 'exit'));
  for (const n of nodes) if (ctx.registry.isOnline(n.id)) await syncExit(ctx, n.id);
}

let timer: NodeJS.Timeout | null = null;
/** Пересчёт всех выходов с небольшой паузой: серия изменений (создали мост, агент прислал IP) даёт один проход. */
export function scheduleExitSync(ctx: Ctx, delayMs = 2000): void {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    void syncAllExits(ctx).catch(() => undefined);
  }, delayMs);
  timer.unref();
}

/** Периодический пересчёт: на случай, если агент выхода пропустил изменения. */
export function startExitFirewall(ctx: Ctx): () => void {
  const t = setInterval(() => void syncAllExits(ctx).catch(() => undefined), 5 * 60_000);
  t.unref();
  return () => clearInterval(t);
}
