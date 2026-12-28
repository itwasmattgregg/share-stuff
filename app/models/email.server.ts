import nodemailer from "nodemailer";

type SendEmailArgs = {
  to: string;
  subject: string;
  text: string;
  html: string;
};

function getSmtpConfig() {
  if (process.env.SMTP_HOST) {
    return {
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT ?? 587),
      secure: process.env.SMTP_SECURE === "true",
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    };
  }

  const resendApiKey = process.env.RESEND_API_KEY;
  if (resendApiKey) {
    return {
      host: "smtp.resend.com",
      port: Number(process.env.SMTP_PORT ?? 587),
      secure: process.env.SMTP_SECURE === "true",
      user: "resend",
      pass: resendApiKey,
    };
  }

  return null;
}

function getTransport() {
  const config = getSmtpConfig();

  if (!config) {
    return null;
  }

  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth:
      config.user && config.pass
        ? {
            user: config.user,
            pass: config.pass,
          }
        : undefined,
    // Nodemailer waits minutes by default, which would hold up queued emails.
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  });
}

export async function sendEmail({ to, subject, text, html }: SendEmailArgs) {
  const from = process.env.EMAIL_FROM ?? "ShareStuff <noreply@sharestuff.local>";
  const transport = getTransport();

  if (!transport) {
    if (process.env.NODE_ENV === "test") return;
    console.info(`[email] To: ${to}\nSubject: ${subject}\n${text}`);
    return;
  }

  await transport.sendMail({
    from,
    to,
    subject,
    text,
    html,
  });
}

export async function sendPasswordResetEmail({
  to,
  resetUrl,
}: {
  to: string;
  resetUrl: string;
}) {
  const subject = "Reset your ShareStuff password";
  const text = `Reset your ShareStuff password using this link (expires in 1 hour):\n\n${resetUrl}\n\nIf you did not request this, you can ignore this email.`;
  const html = `
    <p>Reset your ShareStuff password using the link below. This link expires in 1 hour.</p>
    <p><a href="${resetUrl}">${resetUrl}</a></p>
    <p>If you did not request this, you can ignore this email.</p>
  `;

  await sendEmail({ to, subject, text, html });
}

export async function sendEmailVerificationEmail({
  to,
  verifyUrl,
}: {
  to: string;
  verifyUrl: string;
}) {
  const subject = "Confirm your ShareStuff account";
  const text = `Confirm your ShareStuff account using this link (expires in 24 hours):\n\n${verifyUrl}\n\nYou'll be asked for the password you chose when you signed up. If you don't know it, you can set a new one there.\n\nIf you didn't sign up, ignore this email. Nothing is activated unless you confirm.`;
  const html = `
    <p>Confirm your ShareStuff account using the link below. This link expires in 24 hours.</p>
    <p><a href="${verifyUrl}">${verifyUrl}</a></p>
    <p>You'll be asked for the password you chose when you signed up. If you don't know it, you can set a new one there.</p>
    <p>If you didn't sign up, ignore this email. Nothing is activated unless you confirm.</p>
  `;

  await sendEmail({ to, subject, text, html });
}

/** Sent instead of a verification link when a signup uses a registered email. */
export async function sendAccountExistsEmail({
  to,
  loginUrl,
  resetUrl,
}: {
  to: string;
  loginUrl: string;
  resetUrl: string;
}) {
  const subject = "You already have a ShareStuff account";
  const text = `Someone tried to sign up for ShareStuff with this email address, but you already have an account.\n\nSign in: ${loginUrl}\nReset your password: ${resetUrl}\n\nIf this wasn't you, you can ignore this email. Nothing about your account has changed.`;
  const html = `
    <p>Someone tried to sign up for ShareStuff with this email address, but you already have an account.</p>
    <p><a href="${loginUrl}">Sign in</a> or <a href="${resetUrl}">reset your password</a>.</p>
    <p>If this wasn't you, you can ignore this email. Nothing about your account has changed.</p>
  `;

  await sendEmail({ to, subject, text, html });
}
