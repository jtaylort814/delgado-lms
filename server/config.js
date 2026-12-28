import { resolve } from "node:path";
import "dotenv/config";

const isProduction = process.env.NODE_ENV === "production";

export const config = {
  port: Number(process.env.PORT || 8000),
  host: process.env.HOST || (isProduction ? "0.0.0.0" : "127.0.0.1"),
  databaseUrl: process.env.DATABASE_URL || "",
  authMode: process.env.AUTH_MODE || (isProduction ? "cognito" : "local"),
  sessionSecret: process.env.SESSION_SECRET || (isProduction ? "" : "local-only-session-signing-key-change-me"),
  sessionCookie: "delgado_session",
  localAdminEmail: process.env.LOCAL_ADMIN_EMAIL || "admin@delgado.local",
  localAdminPassword: process.env.LOCAL_ADMIN_PASSWORD || "local-only-change-me",
  localDriverEmail: process.env.LOCAL_DRIVER_EMAIL || "driver@delgado.local",
  localDriverPassword: process.env.LOCAL_DRIVER_PASSWORD || "local-only-change-me",
  // The demo driver login is linked to the existing demo driver record Avery Morgan (DRV-101). When the
  // record does not exist yet (fresh database) it is created with this name instead of a duplicate.
  localDriverId: process.env.LOCAL_DRIVER_ID || "DRV-101",
  localDriverName: process.env.LOCAL_DRIVER_NAME || "Avery Morgan",
  localOfficeEmail: process.env.LOCAL_OFFICE_EMAIL || "office@delgado.local",
  localOfficePassword: process.env.LOCAL_OFFICE_PASSWORD || "local-only-change-me",
  // Empty: link the demo office login to the first existing office employee record; a sample record is
  // created only when none exists.
  localOfficeEmployeeId: process.env.LOCAL_OFFICE_EMPLOYEE_ID || "",
  // Demo accounts and employee-ID logins with temporary passwords exist only for development and testing.
  demoAccountsEnabled: (process.env.AUTH_MODE || (isProduction ? "cognito" : "local")) === "local" && !isProduction,
  bootstrapDeveloperEmail: (process.env.LMS_DEVELOPER_EMAIL || "").trim().toLowerCase(),
  cognitoUserPoolId: process.env.COGNITO_USER_POOL_ID || "",
  cognitoMfaEnrollmentEnabled: process.env.COGNITO_MFA_ENROLLMENT_ENABLED === "true",
  cognitoProvisioningEnabled: process.env.COGNITO_PROVISIONING_ENABLED === "true",
  cognitoProvisioningAccessKeyId: process.env.COGNITO_PROVISIONING_ACCESS_KEY_ID || "",
  cognitoProvisioningSecretAccessKey: process.env.COGNITO_PROVISIONING_SECRET_ACCESS_KEY || "",
  cognitoClientId: process.env.COGNITO_CLIENT_ID || "",
  cognitoClientSecret: process.env.COGNITO_CLIENT_SECRET || "",
  cognitoDomain: process.env.COGNITO_DOMAIN || "",
  cognitoRedirectUri: process.env.COGNITO_REDIRECT_URI || "",
  s3Bucket: process.env.S3_BUCKET || "",
  awsRegion: process.env.AWS_REGION || "us-east-1",
  sesRegion: process.env.SES_REGION || process.env.AWS_REGION || "us-east-1",
  sesAccessKeyId: process.env.SES_ACCESS_KEY_ID || "",
  sesSecretAccessKey: process.env.SES_SECRET_ACCESS_KEY || "",
  sesTestRecipient: (process.env.SES_TEST_RECIPIENT || "").trim().toLowerCase(),
  trainingRemindersEnabled: process.env.TRAINING_REMINDERS_ENABLED === "true",
  trainingTimeZone: process.env.TRAINING_TIME_ZONE || "America/Chicago",
  emailDeliveryEnabled: process.env.EMAIL_DELIVERY_ENABLED === "true",
  sesFromEmail: process.env.SES_FROM_EMAIL || "",
  sesConfigurationSet: process.env.SES_CONFIGURATION_SET || "",
  eventBridgeScheduleRoleArn: process.env.EVENTBRIDGE_SCHEDULE_ROLE_ARN || "",
  // Developer "View as learner" previews are read-only and expire automatically (minutes, 1-120).
  learnerPreviewMinutes: Math.min(120, Math.max(1, Number(process.env.LEARNER_PREVIEW_MINUTES) || 30)),
  localStoragePath: resolve(process.env.LOCAL_STORAGE_PATH || "./data/uploads"),
  staticPath: resolve(process.env.STATIC_PATH || "./_site"),

  // Account management settings
  passwordResetTokenExpiryMinutes: Number(process.env.PASSWORD_RESET_TOKEN_EXPIRY_MINUTES || 60),
  mfaRequiredForAdmins: process.env.MFA_REQUIRED_FOR_ADMINS !== "false",
  mfaAllowOptionalForDrivers: process.env.MFA_ALLOW_OPTIONAL_FOR_DRIVERS !== "false",
  mfaAllowOptionalForOfficeEmployees: process.env.MFA_ALLOW_OPTIONAL_FOR_OFFICE_EMPLOYEES !== "false",
  emailVerificationEnabled: process.env.EMAIL_VERIFICATION_ENABLED === "true",
};

export function validateConfig() {
  if (config.emailDeliveryEnabled) {
    if (!config.sesFromEmail) throw new Error("SES_FROM_EMAIL is required for live email delivery.");
    if (Boolean(config.sesAccessKeyId) !== Boolean(config.sesSecretAccessKey))
      throw new Error("Supply both SES-specific access keys or neither.");
    let url;
    try { url = new URL(process.env.PUBLIC_LMS_URL || ""); } catch {}
    if (!url || (isProduction && url.protocol !== "https:") || !["http:", "https:"].includes(url.protocol))
      throw new Error("PUBLIC_LMS_URL must be a valid LMS URL (HTTPS in production).");
  }
  new Intl.DateTimeFormat("en-US", { timeZone: config.trainingTimeZone });
  if (!config.databaseUrl) throw new Error("DATABASE_URL is required.");
  if (config.authMode === "local") {
    if (process.env.NODE_ENV === "production") throw new Error("Local authentication is disabled in production.");
    return;
  }
  if (config.authMode !== "cognito") throw new Error("AUTH_MODE must be 'local' or 'cognito'.");
  if (config.cognitoProvisioningEnabled && (!config.cognitoProvisioningAccessKeyId || !config.cognitoProvisioningSecretAccessKey))
    throw new Error("Dedicated Cognito provisioning access keys are required when COGNITO_PROVISIONING_ENABLED=true.");
  for (const [name, value] of Object.entries({
    COGNITO_USER_POOL_ID: config.cognitoUserPoolId,
    COGNITO_CLIENT_ID: config.cognitoClientId,
    COGNITO_DOMAIN: config.cognitoDomain,
    COGNITO_REDIRECT_URI: config.cognitoRedirectUri
  })) {
    if (!value) throw new Error(`${name} is required when AUTH_MODE=cognito.`);
  }
}
