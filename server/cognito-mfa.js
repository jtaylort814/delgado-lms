// Cognito self-service MFA. The access token identifies the signed-in user; no
// target user ID, admin AWS credentials, password or authenticator secret is stored.
import {
  CognitoIdentityProviderClient, GetUserCommand, AssociateSoftwareTokenCommand,
  VerifySoftwareTokenCommand, SetUserMFAPreferenceCommand
} from "@aws-sdk/client-cognito-identity-provider";
import { config } from "./config.js";
import { ClientError } from "./errors.js";

export const COGNITO_SELF_SCOPE = "aws.cognito.signin.user.admin";
export const mfaEnabled = () => config.authMode === "cognito" && config.cognitoMfaEnrollmentEnabled;
export const isFreshAuthentication = (authTime, now = Date.now()) =>
  Number.isFinite(authTime) && authTime * 1000 <= now + 30_000 && now - authTime * 1000 <= 5 * 60_000;

export function createSelfMfaProvider({ send }) {
  async function invoke(command) {
    try { return await send(command); }
    catch (error) {
      if (error.name === "CodeMismatchException" || error.name === "EnableSoftwareTokenMFAException")
        throw new ClientError("The authenticator code was not accepted. Use the current six-digit code and try again.", 400);
      if (["TooManyRequestsException", "LimitExceededException"].includes(error.name))
        throw new ClientError("Too many MFA requests. Wait a moment and try again.", 429);
      if (error.name === "NotAuthorizedException")
        throw new ClientError("Sign out and sign in again to refresh your Cognito session. If this continues, contact the LMS Developer.", 403);
      if (error.name === "SoftwareTokenMFANotFoundException")
        throw new ClientError("Authenticator MFA is not enabled in Cognito. Contact the LMS Developer.", 409);
      throw new ClientError("Cognito could not complete the MFA request. Try again or contact the LMS Developer.", 502);
    }
  }
  async function status(token, sub) {
    const user = await invoke(new GetUserCommand({ AccessToken: token }));
    if (!sub || user.UserAttributes?.find(a => a.Name === "sub")?.Value !== sub)
      throw new ClientError("The Cognito identity does not match this session.", 403);
    return { enrolled: user.UserMFASettingList?.includes("SOFTWARE_TOKEN_MFA") === true,
      preferred: user.PreferredMfaSetting === "SOFTWARE_TOKEN_MFA" };
  }
  async function requireNotEnrolled(token, sub) {
    const current = await status(token, sub);
    if (current.enrolled) throw new ClientError("An authenticator is already enrolled. Contact the LMS Developer for device recovery.", 409);
  }
  return {
    status,
    async begin(token, sub) {
      await requireNotEnrolled(token, sub);
      const result = await invoke(new AssociateSoftwareTokenCommand({ AccessToken: token }));
      if (!/^[A-Z2-7]{16,128}$/i.test(result.SecretCode || ""))
        throw new ClientError("Cognito did not return a valid setup key. Try again.", 502);
      return { secret: result.SecretCode };
    },
    async complete(token, sub, code, beforeEnable = async () => {}) {
      if (typeof code !== "string" || !/^\d{6}$/.test(code))
        throw new ClientError("Enter the current six-digit authenticator code.", 400);
      await requireNotEnrolled(token, sub);
      const result = await invoke(new VerifySoftwareTokenCommand({ AccessToken: token, UserCode: code, FriendlyDeviceName: "Delgado LMS" }));
      if (result.Status !== "SUCCESS")
        throw new ClientError("The authenticator code was not accepted. Try again.", 400);
      await beforeEnable();
      await invoke(new SetUserMFAPreferenceCommand({ AccessToken: token, SoftwareTokenMfaSettings: { Enabled: true, PreferredMfa: true } }));
      const current = await status(token, sub);
      if (!current.enrolled || !current.preferred)
        throw new ClientError("Cognito has not confirmed authenticator enrollment. Contact the LMS Developer.", 502);
      return current;
    }
  };
}

export function productionSelfMfaProvider() {
  return createSelfMfaProvider({ send: async command => {
    const client = new CognitoIdentityProviderClient({ region: config.cognitoUserPoolId.split("_")[0], maxAttempts: 1 });
    try { return await client.send(command, { abortSignal: AbortSignal.timeout(10_000) }); }
    finally { client.destroy(); }
  } });
}
