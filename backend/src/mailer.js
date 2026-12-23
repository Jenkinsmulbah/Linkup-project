const config = require("./config");

function getSender() {
  const configured = config.MAIL_FROM.trim();
  const match = configured.match(/^(.*?)\s*<([^<>]+)>$/);
  const email = (match ? match[2] : configured).trim();
  const name = (match && match[1].trim()) || "LINKUP";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    const error = new Error("MAIL_FROM must contain a valid sender email address.");
    error.code = "INVALID_MAIL_FROM";
    throw error;
  }
  return name + " <" + email + ">";
}

async function sendEmail({ to, subject, textContent, htmlContent }) {
  if (!config.emailConfigured) {
    const error = new Error("Email delivery is not configured.");
    error.code = "EMAIL_NOT_CONFIGURED";
    throw error;
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      authorization: "Bearer " + config.RESEND_API_KEY,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      from: getSender(),
      to: [to],
      subject,
      text: textContent,
      html: htmlContent
    }),
    signal: AbortSignal.timeout(15000)
  });

  if (!response.ok) {
    const error = new Error("Resend rejected the email request.");
    error.code = "RESEND_HTTP_" + response.status;
    throw error;
  }

  return response.json();
}

async function sendVerificationEmail(email, verificationUrl) {
  return sendEmail({
    to: email,
    subject: "Verify your LINKUP email address",
    textContent: "Verify your email address by opening this link: " + verificationUrl + "\n\nIf you did not create this account, ignore this message.",
    htmlContent: "<p>Verify your LINKUP email address:</p><p><a href=\"" + verificationUrl + "\">Verify email address</a></p><p>If you did not create this account, ignore this message.</p>"
  });
}

async function sendPasswordResetEmail(email, resetUrl) {
  return sendEmail({
    to: email,
    subject: "Reset your LINKUP password",
    textContent: "A password reset was requested for your LINKUP account. Use this link within the expiry period: " + resetUrl + "\n\nIf you did not request this, ignore this message.",
    htmlContent: "<p>A password reset was requested for your LINKUP account.</p><p><a href=\"" + resetUrl + "\">Reset password</a></p><p>If you did not request this, ignore this message.</p>"
  });
}

module.exports = { sendVerificationEmail, sendPasswordResetEmail };
