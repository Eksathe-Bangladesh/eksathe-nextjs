import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../../src/generated/prisma/client";
import { goodsComplaintTestPolicySettings } from "../../src/lib/application/goods-complaints-test-policy";

/**
 * Seeds SYNTHETIC complaint policy fixtures into the isolated test database
 * only. Refuses to run unless TEST_DATABASE_URL names a test database on
 * loopback port 5433, and re-verifies the connected server identity before
 * writing. Production complaint policies must be provisioned by operations;
 * these fixtures never belong outside a disposable test database.
 */
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error("TEST_DATABASE_URL is required (isolated test database only).");
const parsed = new URL(url);
if (!/(^|_)test($|_)/i.test(parsed.pathname.slice(1)))
  throw new Error("Refusing to seed: TEST_DATABASE_URL must name a test database.");
if (!["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname))
  throw new Error("Refusing to seed: isolated test database must be on loopback.");
if (parsed.port && parsed.port !== "5433")
  throw new Error("Refusing to seed: isolated cluster must be on port 5433.");

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });

const identity = await prisma.$queryRaw<Array<{ database: string; port: number }>>`
  SELECT current_database() AS database, inet_server_port() AS port
`;
const server = identity[0];
if (server?.database !== decodeURIComponent(parsed.pathname.slice(1)) || server.port !== 5433) {
  await prisma.$disconnect();
  throw new Error(
    "Refusing to seed: connected server identity does not match the isolated test database.",
  );
}

for (const [key, value] of Object.entries(goodsComplaintTestPolicySettings)) {
  await prisma.platformSetting.upsert({
    where: { key },
    update: { value: JSON.parse(JSON.stringify(value)) },
    create: { key, value: JSON.parse(JSON.stringify(value)) },
  });
}

await prisma.$disconnect();
console.log(
  `Seeded ${Object.keys(goodsComplaintTestPolicySettings).length} synthetic complaint policy settings into ${server.database} (test fixture only).`,
);
