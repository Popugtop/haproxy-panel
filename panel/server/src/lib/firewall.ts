import { eq } from 'drizzle-orm';
import { isIP } from 'node:net';
import { type DB, schema } from '../db/index.js';

export interface FirewallBridge {
  nodeId: string;
  name: string;
  ip: string;
}

export interface FirewallHints {
  port: number;
  /** Мосты с включённым маршрутом на этот выход, у которых известен корректный IP. */
  bridges: FirewallBridge[];
  /** Мосты, для которых IP не задан или некорректен: правило для них составить нельзя. */
  noIp: string[];
  ufw: string;
  iptables: string;
}

/** Только значения, прошедшие isIP, попадают в команды: текст из БД в шелл не уходит. */
export function firewallCommands(port: number, ips: string[]): Pick<FirewallHints, 'ufw' | 'iptables'> {
  const safe = [...new Set(ips)].filter((ip) => isIP(ip) !== 0);
  const p = Math.trunc(port);
  if (!Number.isInteger(p) || p < 1 || p > 65535) return { ufw: '', iptables: '' };
  const ufw = safe.map((ip) => `ufw allow from ${ip} to any port ${p} proto tcp`).join('\n');
  const iptables = safe.map((ip) => `${isIP(ip) === 6 ? 'ip6tables' : 'iptables'} -I INPUT -s ${ip} -p tcp --dport ${p} -j ACCEPT`).join('\n');
  return { ufw, iptables };
}

/** Что открыть на фаерволе выхода: все мосты (а не только те, у которых уже есть маршрут), чтобы новый мост сразу работал. */
export async function firewallHints(db: DB, exit: { id: string; port: number }): Promise<FirewallHints> {
  const rows = await db.select({ nodeId: schema.nodes.id, name: schema.nodes.name, ip: schema.nodes.ip }).from(schema.nodes).where(eq(schema.nodes.role, 'bridge')).orderBy(schema.nodes.name);
  const bridges: FirewallBridge[] = [];
  const noIp: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const ip = r.ip?.trim() ?? '';
    if (isIP(ip) === 0) noIp.push(r.name);
    else if (!seen.has(ip)) {
      seen.add(ip);
      bridges.push({ nodeId: r.nodeId, name: r.name, ip });
    }
  }
  return { port: exit.port, bridges, noIp, ...firewallCommands(exit.port, bridges.map((b) => b.ip)) };
}
