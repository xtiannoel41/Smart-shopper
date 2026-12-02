// Email sending via SMTP — credentials come only from environment variables.
// Nothing is sent unless SMTP is configured; the server reports clearly
// when it is not, and the PDF can always be downloaded instead.
const nodemailer = require('nodemailer');

function isConfigured() {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS && process.env.EMAIL_TO);
}

function configSummary() {
  return {
    configured: isConfigured(),
    host: process.env.SMTP_HOST || null,
    port: Number(process.env.SMTP_PORT || 587),
    to: process.env.EMAIL_TO || null,
    from: process.env.EMAIL_FROM || process.env.SMTP_USER || null,
  };
}

function createTransport() {
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
}

async function sendChecklist({ pdfBuffer, textBody, subject }) {
  if (!isConfigured()) {
    const err = new Error('Email is not configured. Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and EMAIL_TO (see README).');
    err.code = 'EMAIL_NOT_CONFIGURED';
    throw err;
  }
  const transporter = createTransport();
  const from = process.env.EMAIL_FROM || process.env.SMTP_USER;
  const info = await transporter.sendMail({
    from,
    to: process.env.EMAIL_TO,
    subject: subject || 'Weekly shopping checklist — Smart Shopper',
    text: textBody,
    attachments: [{ filename: 'weekly-shopping-checklist.pdf', content: pdfBuffer, contentType: 'application/pdf' }],
  });
  return { messageId: info.messageId, accepted: info.accepted };
}

module.exports = { isConfigured, configSummary, sendChecklist };
