import { randomBytes } from "node:crypto";

import bcrypt from "bcryptjs";

import { sendEmailVerificationEmail } from "~/models/email.server";
import { validatePassword } from "~/models/password.server";
import { getUserByEmail } from "~/models/user.server";
import { prisma } from "~/db.server";

const VERIFICATION_TOKEN_EXPIRY_MS = 24 * 60 * 60 * 1000;

function createVerificationToken() {
  return randomBytes(32).toString("base64url");
}

export function getEmailVerificationExpiryDate(from = new Date()) {
  return new Date(from.getTime() + VERIFICATION_TOKEN_EXPIRY_MS);
}

export function isEmailVerificationTokenValid(token: { expiresAt: Date }) {
  return token.expiresAt.getTime() > Date.now();
}

/** Unexpired, and for an account that still has something to verify. */
export function isEmailVerificationTokenUsable<
  Token extends { expiresAt: Date; user: { emailVerifiedAt: Date | null } }
>(token: Token | null): token is Token {
  return Boolean(
    token && isEmailVerificationTokenValid(token) && !token.user.emailVerifiedAt
  );
}

export async function sendEmailVerification({
  userId,
  origin,
}: {
  userId: string;
  origin: string;
}) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, emailVerifiedAt: true },
  });

  if (!user || user.emailVerifiedAt) {
    return;
  }

  await prisma.emailVerificationToken.deleteMany({
    where: { userId: user.id },
  });

  const token = createVerificationToken();
  await prisma.emailVerificationToken.create({
    data: {
      token,
      userId: user.id,
      expiresAt: getEmailVerificationExpiryDate(),
    },
  });

  const verifyUrl = `${origin}/verify-email/${token}`;
  await sendEmailVerificationEmail({
    to: user.email,
    verifyUrl,
  });
}

export async function requestEmailVerification({
  email,
  origin,
}: {
  email: string;
  origin: string;
}) {
  const user = await getUserByEmail(email);

  if (!user || user.emailVerifiedAt) {
    return { sent: true };
  }

  await sendEmailVerification({ userId: user.id, origin });
  return { sent: true };
}

export async function getEmailVerificationToken({ token }: { token: string }) {
  return prisma.emailVerificationToken.findUnique({
    where: { token },
    include: {
      user: {
        select: { id: true, email: true, emailVerifiedAt: true },
      },
    },
  });
}

type ConfirmEmailResult =
  | { status: "ok"; userId: string }
  | { status: "wrong-password" }
  | { status: "invalid-token" };

/**
 * Verifies the email of someone who opened the emailed link and knows the
 * account's password. The link alone is not enough: whoever signed up chose the
 * password, and that may not be the person who owns the inbox.
 */
export async function confirmEmailWithPassword({
  token,
  password,
}: {
  token: string;
  password: string;
}): Promise<ConfirmEmailResult> {
  const verificationToken = await prisma.emailVerificationToken.findUnique({
    where: { token },
    include: { user: { include: { password: true } } },
  });

  if (!isEmailVerificationTokenUsable(verificationToken)) {
    return { status: "invalid-token" };
  }

  const { userId, user } = verificationToken;
  const matches = user.password
    ? await bcrypt.compare(password, user.password.hash)
    : false;
  if (!matches) return { status: "wrong-password" };

  return consumeTokenAndVerify({ token, userId });
}

/**
 * Verifies the email of someone who opened the emailed link but doesn't know
 * the account's password, replacing it with one they choose. Receiving the
 * token proves control of the inbox, exactly as it does for a password reset.
 */
export async function confirmEmailWithNewPassword({
  token,
  password,
}: {
  token: string;
  password: string;
}): Promise<ConfirmEmailResult> {
  const passwordError = validatePassword(password);
  if (passwordError) {
    throw new Error(passwordError);
  }

  const verificationToken = await getEmailVerificationToken({ token });
  if (!isEmailVerificationTokenUsable(verificationToken)) {
    return { status: "invalid-token" };
  }

  return consumeTokenAndVerify({
    token,
    userId: verificationToken.userId,
    newPasswordHash: await bcrypt.hash(password, 10),
  });
}

/**
 * Deleting the token is what claims it. A new signup for the same address
 * replaces the password and deletes the token together, so if that happened
 * since the token was read, nothing is verified.
 */
async function consumeTokenAndVerify({
  token,
  userId,
  newPasswordHash,
}: {
  token: string;
  userId: string;
  newPasswordHash?: string;
}): Promise<ConfirmEmailResult> {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.emailVerificationToken.deleteMany({
      where: { token },
    });
    if (count === 0) return { status: "invalid-token" };

    if (newPasswordHash) {
      await tx.password.upsert({
        where: { userId },
        update: { hash: newPasswordHash },
        create: { userId, hash: newPasswordHash },
      });
      await tx.passwordResetToken.deleteMany({ where: { userId } });
    }

    await tx.user.update({
      where: { id: userId },
      data: { emailVerifiedAt: new Date() },
    });
    await tx.emailVerificationToken.deleteMany({ where: { userId } });

    return { status: "ok", userId };
  });
}
