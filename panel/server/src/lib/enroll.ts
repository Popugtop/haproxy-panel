import { eq } from 'drizzle-orm';
import { schema, type DB } from '../db/index.js';
import { randomToken, sha256Hex } from './crypto.js';

export const ENROLL_TTL_MS = 24 * 3600e3;

/** Новый одноразовый токен установки агента (прежний перестаёт действовать). Для сервера-выхода команда с флагом --exit. */
export async function issueEnrollment(db: DB, publicUrl: string, nodeId: string, asExit = false) {
  const token = randomToken('enr', 24);
  const expiresAt = new Date(Date.now() + ENROLL_TTL_MS);
  await db.update(schema.nodes).set({ enrollTokenHash: sha256Hex(token), enrollExpiresAt: expiresAt }).where(eq(schema.nodes.id, nodeId));
  return { token, expiresAt, command: `curl -fsSL ${publicUrl}/install.sh | bash -s -- ${token}${asExit ? ' --exit' : ''}` };
}
