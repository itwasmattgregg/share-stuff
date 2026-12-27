import type { Password, User } from "@prisma/client";
import bcrypt from "bcryptjs";

import { prisma } from "~/db.server";
import { normalizeEmail } from "~/utils/email";

export type { User } from "@prisma/client";

export async function getUserById(id: User["id"]) {
  return prisma.user.findUnique({ where: { id } });
}

/** Cheap check for every authenticated request. */
export async function getAccountStatus(id: User["id"]) {
  const user = await prisma.user.findUnique({
    where: { id },
    select: { suspendedAt: true },
  });
  if (!user) return "missing" as const;
  return user.suspendedAt ? ("suspended" as const) : ("active" as const);
}

/**
 * New accounts are stored with a normalised email, but older rows may contain
 * capitals, so fall back to a case-insensitive match when the normalised
 * address isn't found.
 */
export async function getUserByEmail(email: User["email"]) {
  const normalizedEmail = normalizeEmail(email);
  const user = await prisma.user.findUnique({
    where: { email: normalizedEmail },
  });
  if (user) return user;

  const [legacyMatch] = await prisma.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "User"
    WHERE lower("email") = ${normalizedEmail}
    ORDER BY "createdAt" ASC
    LIMIT 1
  `;

  return legacyMatch ? getUserById(legacyMatch.id) : null;
}

export async function createUser(
  email: User["email"],
  password: string,
  name?: string
) {
  const hashedPassword = await bcrypt.hash(password, 10);

  return prisma.user.create({
    data: {
      email: normalizeEmail(email),
      name,
      password: {
        create: {
          hash: hashedPassword,
        },
      },
    },
  });
}

/**
 * Signs up an address that may already be taken.
 *
 * - Verified account: nothing changes; the caller must not reveal it exists.
 * - Unverified account: nobody has proved they own the address, so the new
 *   signup replaces the old one entirely. Otherwise someone could register a
 *   stranger's address first and keep a working password once it is verified.
 */
export async function registerUser({
  email,
  password,
  name,
}: {
  email: string;
  password: string;
  name?: string;
}): Promise<{ status: "registered" | "already-verified"; user: User }> {
  const existingUser = await getUserByEmail(email);

  if (!existingUser) {
    const user = await createUser(email, password, name);
    return { status: "registered", user };
  }

  // Hash even when it goes unused so response times don't differ.
  const hash = await bcrypt.hash(password, 10);

  if (existingUser.emailVerifiedAt) {
    return { status: "already-verified", user: existingUser };
  }

  const userId = existingUser.id;
  // Re-check "still unverified" inside the transaction: hashing above takes
  // long enough for the real owner to confirm the account in between, and a
  // late overwrite would put this signup's password on a verified account.
  const user = await prisma.$transaction(async (tx) => {
    const claimed = await tx.user.updateMany({
      where: { id: userId, emailVerifiedAt: null },
      data: { email: normalizeEmail(email), name: name ?? null },
    });

    if (claimed.count === 0) {
      return null;
    }

    await tx.emailVerificationToken.deleteMany({ where: { userId } });
    await tx.passwordResetToken.deleteMany({ where: { userId } });
    // Only an invite used by the earlier signup can have created these.
    await tx.communityMembership.deleteMany({ where: { userId } });
    await tx.password.upsert({
      where: { userId },
      create: { userId, hash },
      update: { hash },
    });

    return tx.user.findUniqueOrThrow({ where: { id: userId } });
  });

  if (!user) {
    return { status: "already-verified", user: existingUser };
  }

  return { status: "registered", user };
}

export async function deleteUserByEmail(email: User["email"]) {
  return prisma.user.delete({ where: { email } });
}

export async function verifyLogin(
  email: User["email"],
  password: Password["hash"]
) {
  const user = await getUserByEmail(email);
  const storedPassword = user
    ? await prisma.password.findUnique({ where: { userId: user.id } })
    : null;

  if (!user || !storedPassword) {
    return { status: "invalid" as const };
  }

  const isValid = await bcrypt.compare(password, storedPassword.hash);

  if (!isValid) {
    return { status: "invalid" as const };
  }

  // Only revealed to someone who knows the password.
  if (user.suspendedAt) {
    return { status: "suspended" as const };
  }

  if (!user.emailVerifiedAt) {
    return { status: "unverified" as const, email: user.email };
  }

  return { status: "ok" as const, user };
}
