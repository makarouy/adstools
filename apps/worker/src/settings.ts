import type { PrismaClient } from "@socialflow/database";
import { decryptSecret } from "@socialflow/shared";

/**
 * Resolve an integration setting the same way the API does: the encrypted
 * `platform_settings` row (set from the admin UI) wins, falling back to the
 * process environment. Lets admin-configured credentials take effect in the
 * worker without a redeploy.
 */
export async function setting(prisma: PrismaClient, key: string): Promise<string> {
  try {
    const row = await (prisma as unknown as { platformSetting: { findUnique: (a: unknown) => Promise<{ value: string } | null> } })
      .platformSetting.findUnique({ where: { key } });
    if (row?.value) {
      try { return decryptSecret(row.value); } catch { /* corrupt → env */ }
    }
  } catch { /* table missing / db hiccup → env */ }
  return process.env[key] ?? "";
}
