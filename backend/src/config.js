const { z } = require("zod");

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  APP_BASE_URL: z.string().url(),
  ALLOWED_ORIGINS: z.string().default("https://jenkinsmulbah.github.io"),
  DATABASE_URL: z.string().min(1),
  CSRF_SECRET: z.string().min(32),
  SESSION_PEPPER: z.string().min(32),
  BREVO_API_KEY: z.string().optional().default(""),
  SMTP_HOST: z.string().optional().default(""),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_SECURE: z.string().default("false"),
  SMTP_USER: z.string().optional().default(""),
  SMTP_PASS: z.string().optional().default(""),
  MAIL_FROM: z.string().default("LINKUP <no-reply@example.com>"),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(30).default(7),
  PASSWORD_RESET_TTL_MINUTES: z.coerce.number().int().min(5).max(60).default(30),
  EMAIL_VERIFICATION_TTL_HOURS: z.coerce.number().int().min(1).max(72).default(24)
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const issues = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
  throw new Error(`Invalid environment configuration: ${issues.join("; ")}`);
}

const config = parsed.data;
config.allowedOrigins = [...new Set(config.ALLOWED_ORIGINS.split(",").map((value) => value.trim()).filter(Boolean))];
config.cookieSecure = config.NODE_ENV === "production";
config.emailConfigured = Boolean(config.BREVO_API_KEY && config.MAIL_FROM && config.MAIL_FROM !== "LINKUP <no-reply@example.com>");
config.smtpConfigured = Boolean(config.SMTP_HOST && config.SMTP_USER && config.SMTP_PASS);
config.smtpSecure = config.SMTP_SECURE === "true";

module.exports = config;
