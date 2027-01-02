// Dedicated, server-only Cognito transport. Never reuse S3/SES credentials or claim an existing
// identity by email. Only a valid LMS invitation can initiate creation of a new identity.
import { randomBytes } from "node:crypto";
import { config } from "./config.js";
import { ClientError } from "./errors.js";
import {
  CognitoIdentityProviderClient, AdminCreateUserCommand, AdminGetUserCommand,
  AdminSetUserPasswordCommand, AdminResetUserPasswordCommand
} from "@aws-sdk/client-cognito-identity-provider";

export function cognitoProvisioningEnabled() {
  return config.authMode === "cognito" && config.cognitoProvisioningEnabled &&
    Boolean(config.cognitoProvisioningAccessKeyId && config.cognitoProvisioningSecretAccessKey);
}

export function requireCognitoProvisioning() {
  if (!cognitoProvisioningEnabled()) throw new ClientError("Cognito account provisioning is not enabled. Contact the LMS Developer.", 503);
}

export function requireTestRecipient(email) {
  if (config.sesTestRecipient && String(email).trim().toLowerCase() !== config.sesTestRecipient)
    throw new ClientError("Account email is restricted to the configured test recipient.", 409);
}

function attr(attributes, name) {
  return attributes?.find(item => item.Name === name)?.Value;
}

// Exposed for transport tests with a fake AWS sender; no credentials or network required.
export function createCognitoAccountProvider({ send, userPoolId }) {
  const invoke = async (command) => {
    try { return await send(command); }
    catch (error) {
      if (["UsernameExistsException", "AliasExistsException"].includes(error.name))
        throw new ClientError("An existing Cognito identity conflicts with this account. Contact the LMS Developer; no existing identity was linked or changed.", 409);
      if (["InvalidPasswordException", "PasswordHistoryPolicyViolationException"].includes(error.name))
        throw new ClientError("The password does not meet the Cognito password policy. Choose a different password.", 400);
      // Do not reflect provider error text, request data, or credentials to the browser/log.
      throw new ClientError("Cognito could not complete the account operation. Contact the LMS Developer and try again later.", 502);
    }
  };
  const verify = async ({ sub, username, email }) => {
    if (!sub || !username) throw new ClientError("This account has no managed Cognito identity. Contact the LMS Developer.", 409);
    const current = await invoke(new AdminGetUserCommand({ UserPoolId: userPoolId, Username: username }));
    if (attr(current.UserAttributes, "sub") !== sub ||
        String(attr(current.UserAttributes, "email") || "").toLowerCase() !== email.toLowerCase() ||
        attr(current.UserAttributes, "email_verified") !== "true" || current.Enabled !== true)
      throw new ClientError("The linked Cognito account no longer matches the LMS record. No password was changed.", 409);
    return current;
  };
  return {
    async create(email) {
      // The single-use activation link proves control of the mailbox. Cognito must not send a second
      // invitation or transfer an alias. The generated temporary password never leaves this process.
      const result = await invoke(new AdminCreateUserCommand({ UserPoolId: userPoolId, Username: email,
        UserAttributes: [{ Name: "email", Value: email }, { Name: "email_verified", Value: "true" }],
        TemporaryPassword: `Aa1!${randomBytes(32).toString("hex")}`, MessageAction: "SUPPRESS", ForceAliasCreation: false }));
      const created = result.User;
      const sub = attr(created?.Attributes, "sub");
      if (!sub || !created?.Username || String(attr(created.Attributes, "email") || "").toLowerCase() !== email.toLowerCase())
        throw new ClientError("Cognito did not return a verified account identity. Contact the LMS Developer.", 502);
      return { sub, username: created.Username };
    },
    async setPassword(identity, password) {
      await verify(identity);
      await invoke(new AdminSetUserPasswordCommand({ UserPoolId: userPoolId, Username: identity.username, Password: password, Permanent: true }));
    },
    async mfaStatus(identity) {
      const current = await verify(identity);
      return { enrolled: current.UserMFASettingList?.includes("SOFTWARE_TOKEN_MFA") === true,
        preferred: current.PreferredMfaSetting === "SOFTWARE_TOKEN_MFA" };
    },
    async requireMfa(identity, { authenticatorOnly = false } = {}) {
      const current = await verify(identity);
      if (authenticatorOnly ? !(current.UserMFASettingList?.includes("SOFTWARE_TOKEN_MFA") && current.PreferredMfaSetting === "SOFTWARE_TOKEN_MFA") : !current.UserMFASettingList?.some(method => ["SOFTWARE_TOKEN_MFA", "SMS_MFA", "EMAIL_OTP"].includes(method)))
        throw new ClientError("The employee must enroll in Cognito MFA before receiving Administrator access.", 409);
    },
    async resetPassword(identity) {
      await verify(identity);
      await invoke(new AdminResetUserPasswordCommand({ UserPoolId: userPoolId, Username: identity.username }));
    }
  };
}

export function productionCognitoProvider() {
  requireCognitoProvisioning();
  const options = {
    region: config.cognitoUserPoolId.split("_")[0], maxAttempts: 1,
    credentials: { accessKeyId: config.cognitoProvisioningAccessKeyId, secretAccessKey: config.cognitoProvisioningSecretAccessKey }
  };
  return createCognitoAccountProvider({ userPoolId: config.cognitoUserPoolId, send: async command => {
    const client = new CognitoIdentityProviderClient(options);
    try { return await client.send(command, { abortSignal: AbortSignal.timeout(15000) }); }
    finally { client.destroy(); }
  } });
}
