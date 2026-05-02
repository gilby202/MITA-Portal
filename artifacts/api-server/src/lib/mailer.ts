import nodemailer, { type Transporter } from "nodemailer";
import { logger } from "./logger";

export interface MailAttachment {
  filename: string;
  contentType: string;
  content: Buffer;
}

export interface SendMailInput {
  to: string;
  subject: string;
  text: string;
  html?: string;
  attachments?: MailAttachment[];
  category?: string;
}

export interface SendMailResult {
  delivered: boolean;
  transport: "smtp" | "json";
  messageId: string;
}

let cachedTransport: { transporter: Transporter; kind: "smtp" | "json" } | null = null;

function buildTransport(): { transporter: Transporter; kind: "smtp" | "json" } {
  const host = process.env.SMTP_HOST;
  const port = process.env.SMTP_PORT ? Number(process.env.SMTP_PORT) : undefined;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;

  if (host && port) {
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465 || process.env.SMTP_SECURE === "true",
      auth: user && pass ? { user, pass } : undefined,
    });
    return { transporter, kind: "smtp" };
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "Email transport is not configured. Set SMTP_HOST and SMTP_PORT (and SMTP_USER/SMTP_PASS if required) before sending mail in production.",
    );
  }

  // Development fallback: nodemailer's JSON transport actually composes a
  // valid RFC 5322 message (including base64-encoded attachments) and
  // returns it instead of dispatching, which is enough for end-to-end
  // verification without a real SMTP server.
  const transporter = nodemailer.createTransport({ jsonTransport: true });
  logger.warn(
    {},
    "mailer.using_json_transport: SMTP_HOST/SMTP_PORT not configured; emails will be composed but NOT delivered. Configure SMTP for real sends.",
  );
  return { transporter, kind: "json" };
}

function getTransport(): { transporter: Transporter; kind: "smtp" | "json" } {
  if (!cachedTransport) cachedTransport = buildTransport();
  return cachedTransport;
}

export function resetMailerForTest(): void {
  cachedTransport = null;
}

export async function sendMail(input: SendMailInput): Promise<SendMailResult> {
  if (!input.to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.to)) {
    throw new Error("Invalid recipient email address");
  }

  const { transporter, kind } = getTransport();
  const from =
    process.env.MAIL_FROM ??
    process.env.SMTP_FROM ??
    "no-reply@it-employee-portal.local";

  const info = await transporter.sendMail({
    from,
    to: input.to,
    subject: input.subject,
    text: input.text,
    html: input.html,
    attachments: (input.attachments ?? []).map((a) => ({
      filename: a.filename,
      content: a.content,
      contentType: a.contentType,
    })),
  });

  const totalAttachmentBytes = (input.attachments ?? []).reduce(
    (n, a) => n + (a.content?.byteLength ?? 0),
    0,
  );

  logger.info(
    {
      mail: {
        to: input.to,
        from,
        subject: input.subject,
        category: input.category ?? null,
        transport: kind,
        messageId: info.messageId,
        accepted: (info as { accepted?: unknown[] }).accepted,
        rejected: (info as { rejected?: unknown[] }).rejected,
        attachments: (input.attachments ?? []).map((a) => ({
          filename: a.filename,
          contentType: a.contentType,
          bytes: a.content?.byteLength ?? 0,
        })),
        totalAttachmentBytes,
      },
    },
    "mailer.send",
  );

  // For SMTP, "delivered" means the server accepted the message for relay.
  // For the dev json transport, we return delivered=false to make it
  // unmistakable in logs and tests that no real send occurred.
  const delivered = kind === "smtp"
    ? !((info as { rejected?: unknown[] }).rejected?.length)
    : false;

  return {
    delivered,
    transport: kind,
    messageId: info.messageId ?? `local-${Date.now()}`,
  };
}
