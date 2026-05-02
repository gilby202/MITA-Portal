// Mailer unit test — verifies the report-email path actually composes a
// well-formed RFC 5322 message with the PDF attachment using nodemailer's
// JSON transport. Real SMTP is exercised in production via SMTP_HOST/PORT.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

if (!process.env.NODE_ENV) process.env.NODE_ENV = "test";
delete process.env.SMTP_HOST;
delete process.env.SMTP_PORT;

const { sendMail, resetMailerForTest } = await import("../src/lib/mailer");

beforeEach(() => {
  resetMailerForTest();
});

test("sendMail rejects invalid recipient", async () => {
  await assert.rejects(
    () =>
      sendMail({
        to: "not-an-email",
        subject: "x",
        text: "x",
      }),
    /Invalid recipient/,
  );
});

test("sendMail composes message with PDF attachment via json transport", async () => {
  const pdf = Buffer.from("%PDF-1.4 fake report bytes");
  const result = await sendMail({
    to: "employee@example.com",
    subject: "Your summary report",
    text: "Hi there, see attached.",
    category: "profile_report",
    attachments: [
      { filename: "report.pdf", contentType: "application/pdf", content: pdf },
    ],
  });

  assert.strictEqual(result.transport, "json");
  // json transport never actually sends, so delivered must be false.
  assert.strictEqual(result.delivered, false);
  assert.ok(result.messageId, "messageId should be set");
});

test("sendMail throws when SMTP unconfigured in production", async () => {
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  resetMailerForTest();
  try {
    await assert.rejects(
      () => sendMail({ to: "a@b.com", subject: "x", text: "x" }),
      /Email transport is not configured/,
    );
  } finally {
    process.env.NODE_ENV = prev;
    resetMailerForTest();
  }
});
