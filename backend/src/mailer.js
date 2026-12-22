const nodemailer = require("nodemailer");
const config = require("./config");

let transport;

function getTransport() {
  if (!config.smtpConfigured) {
    const error = new Error("Email delivery is not configured.");
    error.code = "EMAIL_NOT_CONFIGURED";
    throw error;
  }

  if (!transport) {
    transport = nodemailer.createTransport({
      host: config.SMTP_HOST,
      port: config.SMTP_PORT,
      secure: config.smtpSecure,
      auth: { user: config.SMTP_USER, pass: config.SMTP_PASS },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000
    });
  }

  return transport;
}

async function sendVerificationEmail(email, verificationUrl) {
  await getTransport().sendMail({
    from: config.MAIL_FROM,
    to: email,
    subject: "Verify your LINKUP email address",
    text: `Verify your email address by opening this link: ${verificationUrl}\n\nIf you did not create this account, ignore this message.`,
    html: `<p>Verify your LINKUP email address:</p><p><a href="${verificationUrl}">Verify email address</a></p><p>If you did not create this account, ignore this message.</p>`
  });
}

async function sendPasswordResetEmail(email, resetUrl) {
  await getTransport().sendMail({
    from: config.MAIL_FROM,
    to: email,
    subject: "Reset your LINKUP password",
    text: `A password reset was requested for your LINKUP account. Use this link within the expiry period: ${resetUrl}\n\nIf you did not request this, ignore this message.`,
    html: `<p>A password reset was requested for your LINKUP account.</p><p><a href="${resetUrl}">Reset password</a></p><p>If you did not request this, ignore this message.</p>`
  });
}

module.exports = { sendVerificationEmail, sendPasswordResetEmail };
