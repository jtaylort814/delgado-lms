// Outbound email for account provisioning (invitations, password resets).
//
// Every message is recorded in the existing notification_outbox so administrators can review it in the
// Notifications "Delivery history" and the Account Management development mailbox. Real delivery only
// happens when EMAIL_DELIVERY_ENABLED=true and SES_FROM_EMAIL are configured; otherwise messages are
// stored as "Simulated", which doubles as the development email-testing mechanism.
import { randomUUID } from "node:crypto";
import { config } from "./config.js";

export function emailDeliveryConfigured() {
  return Boolean(config.emailDeliveryEnabled && config.sesFromEmail);
}

export function renderTemplate(subject, body, values) {
  let renderedSubject = String(subject || "");
  let renderedBody = String(body || "");
  for (const [token, value] of Object.entries(values)) {
    renderedSubject = renderedSubject.split(token).join(String(value ?? ""));
    renderedBody = renderedBody.split(token).join(String(value ?? ""));
  }
  return { subject: renderedSubject, body: renderedBody };
}

export async function deliverWithSes({ recipient, subject, body }) {
  if (config.sesTestRecipient && String(recipient).trim().toLowerCase() !== config.sesTestRecipient)
    throw new Error("SES sandbox test: recipient is outside the configured single-address test restriction.");
  if (Boolean(config.sesAccessKeyId) !== Boolean(config.sesSecretAccessKey))
    throw new Error("Both SES access keys must be configured together.");
  const { SESClient, SendEmailCommand } = await import("@aws-sdk/client-ses");
  const client = new SESClient({
    region: config.sesRegion, maxAttempts: 1,
    ...(config.sesAccessKeyId ? { credentials: { accessKeyId: config.sesAccessKeyId, secretAccessKey: config.sesSecretAccessKey } } : {})
  });
  try {
    const response = await client.send(new SendEmailCommand({
      Source: config.sesFromEmail,
      Destination: { ToAddresses: [recipient] },
      Message: {
        Subject: { Data: subject, Charset: "UTF-8" },
        Body: { Text: { Data: body, Charset: "UTF-8" } }
      },
      ...(config.sesConfigurationSet ? { ConfigurationSetName: config.sesConfigurationSet } : {})
    }), { abortSignal: AbortSignal.timeout(20000) });
    return response.MessageId || null;
  } finally {
    client.destroy();
  }
}

/**
 * Records (and, when configured, delivers) an account email.
 * `secrets` lists values (such as link tokens) that must not be persisted once real delivery is used.
 */
export async function sendAccountEmail(db, { type, recipient, subject, body, driverId = null, officeEmployeeId = null, secrets = [] }) {
  const id = randomUUID();
  const key = `${type}:${recipient.toLowerCase()}:${id}`;
  let deliveryStatus = "Simulated";
  let lastError = "";
  let storedBody = body;
  let storedSubject = subject;
  let messageId = null;
  if (emailDeliveryConfigured()) {
    try {
      messageId = await deliverWithSes({ recipient, subject, body });
      deliveryStatus = "Sent";
    } catch (error) {
      deliveryStatus = "Failed";
      lastError = error.message || "Email delivery failed.";
    }
  }
  // Never persist activation/reset secrets in production, even after a misconfigured or failed send.
  if (config.authMode !== "local" || process.env.NODE_ENV === "production" || emailDeliveryConfigured()) {
    for (const secret of secrets) if (secret) {
      storedBody = storedBody.split(secret).join("[redacted]");
      storedSubject = storedSubject.split(secret).join("[redacted]");
      lastError = lastError.split(secret).join("[redacted]");
    }
  }
  await db.query(
    `INSERT INTO notification_outbox
     (id, notification_type, driver_id, office_employee_id, recipient, subject, body, delivery_status, attempts, last_error, notification_key, sent_at, ses_message_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1,$9,$10,$11,$12)`,
    [id, type, driverId, officeEmployeeId, recipient, storedSubject, storedBody, deliveryStatus, lastError, key,
      deliveryStatus === "Sent" ? new Date().toISOString() : null, messageId]
  );
  return { id, deliveryStatus, lastError, simulated: deliveryStatus === "Simulated" };
}
