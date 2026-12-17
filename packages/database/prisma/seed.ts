import { PrismaClient } from "@prisma/client";
import { PLAN_CATALOG } from "@socialflow/shared";

const prisma = new PrismaClient();

async function main(): Promise<void> {
  for (const plan of PLAN_CATALOG) {
    await prisma.plan.upsert({
      where: { code: plan.code },
      update: { name: plan.name, priceCents: plan.priceCents, interval: plan.interval, active: true },
      create: {
        code: plan.code,
        name: plan.name,
        priceCents: plan.priceCents,
        interval: plan.interval,
        features: {
          create: plan.features.map((f) => ({
            featureKey: f.key,
            limitValue: f.limit,
            enabled: f.limit === null || f.limit > 0,
          })),
        },
      },
    });
  }
  console.info(`Seeded ${PLAN_CATALOG.length} plans`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
