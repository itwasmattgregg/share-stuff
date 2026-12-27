// Development version. scripts/make-admin.js is the same script in plain
// JavaScript for production, where ts-node isn't installed. Keep them in sync.

import { PrismaClient } from "@prisma/client";

const USAGE = "Usage: npx ts-node scripts/make-admin.ts <email> [--super]";

const prisma = new PrismaClient();

async function makeAdmin() {
  const args = process.argv.slice(2);
  const flags = args.filter((arg) => arg.startsWith("--"));
  const emails = args.filter((arg) => !arg.startsWith("--"));

  if (emails.length !== 1 || flags.some((flag) => flag !== "--super")) {
    throw new Error(`Please provide one email address\n${USAGE}`);
  }

  const role = flags.includes("--super") ? "SUPER_ADMIN" : "ADMIN";
  const email = emails[0].trim();

  // Accounts are stored in lowercase, but older ones may contain capitals.
  const [match] = await prisma.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "User"
    WHERE lower("email") = ${email.toLowerCase()}
    ORDER BY "email" = ${email} DESC
    LIMIT 1
  `;
  const user = match
    ? await prisma.user.findUnique({ where: { id: match.id } })
    : null;

  if (!user) {
    throw new Error(
      `User with email ${email} not found. Make sure they have registered first.`
    );
  }

  if (user.role === "SUPER_ADMIN" && role === "ADMIN") {
    console.log(`${user.email} is already a SUPER_ADMIN; nothing changed.`);
    return;
  }

  await prisma.user.update({ where: { id: user.id }, data: { role } });

  console.log(`✅ ${user.email} (${user.name || "no name set"}) is now ${role}`);
}

makeAdmin()
  .catch((error) => {
    console.error(`❌ ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
