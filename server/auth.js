import { randomBytes } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { CognitoJwtVerifier } from "aws-jwt-verify";
import { config } from "./config.js";
import { COGNITO_SELF_SCOPE, mfaEnabled } from "./cognito-mfa.js";

const issuer = config.cognitoUserPoolId
  ? `https://cognito-idp.${config.awsRegion}.amazonaws.com/${config.cognitoUserPoolId}`
  : "";
const cognitoVerifier = config.authMode === "cognito" && issuer
  ? CognitoJwtVerifier.create({
    userPoolId: config.cognitoUserPoolId,
    tokenUse: "access",
    clientId: config.cognitoClientId
  })
  : null;

function cookieOptions({ secure = process.env.NODE_ENV === "production", maxAge = 8 * 60 * 60 } = {}) {
  return `Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

export function setSessionCookie(res, token) {
  res.setHeader("Set-Cookie", `${config.sessionCookie}=${encodeURIComponent(token)}; ${cookieOptions()}`);
}

export function clearSessionCookie(res) {
  res.setHeader("Set-Cookie", `${config.sessionCookie}=; ${cookieOptions({ maxAge: 0 })}`);
}

export function readCookie(req, name) {
  const value = req.headers.cookie?.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);
  return value ? decodeURIComponent(value) : "";
}

export async function createLocalSession(user) {
  return new SignJWT({ role: user.role })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user.id)
    .setIssuer("delgado-lms-local")
    .setIssuedAt()
    .setExpirationTime("8h")
    .sign(new TextEncoder().encode(config.sessionSecret));
}

export async function verifySession(token) {
  if (config.authMode === "local") {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(config.sessionSecret), {
      issuer: "delgado-lms-local"
    });
    return { userId: String(payload.sub), source: "local" };
  }
  const claims = await cognitoVerifier.verify(token);
  return { cognitoSub: claims.sub, authTime: claims.auth_time, scope: claims.scope || "", amr: claims.amr, source: "cognito" };
}

export async function createCognitoLogin(res) {
  const state = randomBytes(24).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const challenge = Buffer.from(await cryptoSubtleDigest(verifier)).toString("base64url");
  res.setHeader("Set-Cookie", `delgado_oauth=${encodeURIComponent(JSON.stringify({ state, verifier }))}; Path=/api/auth/cognito; HttpOnly; SameSite=Lax; Max-Age=600${process.env.NODE_ENV === "production" ? "; Secure" : ""}`);
  const url = new URL("/oauth2/authorize", config.cognitoDomain);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: config.cognitoClientId,
    redirect_uri: config.cognitoRedirectUri,
    scope: mfaEnabled() ? `openid email ${COGNITO_SELF_SCOPE}` : "openid email",
    prompt: "login",
    state,
    code_challenge_method: "S256",
    code_challenge: challenge
  });
  return url.toString();
}

async function cryptoSubtleDigest(value) {
  return globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
}

export async function exchangeCognitoCode(code, oauthState) {
  const cookie = readCookie({ headers: { cookie: oauthState.cookie } }, "delgado_oauth");
  if (!cookie) throw new Error("Cognito login state is missing.");
  const stored = JSON.parse(cookie);
  if (!stored.state || stored.state !== oauthState.state || !stored.verifier) {
    throw new Error("Cognito login state is invalid.");
  }
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: config.cognitoClientId,
    code,
    redirect_uri: config.cognitoRedirectUri,
    code_verifier: stored.verifier
  });
  const headers = { "content-type": "application/x-www-form-urlencoded" };
  if (config.cognitoClientSecret) {
    headers.authorization = `Basic ${Buffer.from(`${config.cognitoClientId}:${config.cognitoClientSecret}`).toString("base64")}`;
  }
  const response = await fetch(new URL("/oauth2/token", config.cognitoDomain), { method: "POST", headers, body });
  if (!response.ok) throw new Error(`Cognito token exchange failed (${response.status}).`);
  const tokens = await response.json();
  const claims = await cognitoVerifier.verify(tokens.access_token);
  return { token: tokens.access_token, cognitoSub: claims.sub, authTime: claims.auth_time };
}


// Cognito requires navigation in the browser, not a back-end fetch, to clear its login cookie.
// The return URL is derived from our configured callback origin, never request input.
export function cognitoLogoutUrl() {
  const url = new URL("/logout", config.cognitoDomain);
  url.search = new URLSearchParams({
    client_id: config.cognitoClientId,
    logout_uri: new URL("/", config.cognitoRedirectUri).toString()
  });
  return url.toString();
}

export function clearCognitoCookies(res) {
  clearSessionCookie(res);
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.append("Set-Cookie", `delgado_oauth=; Path=/api/auth/cognito; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
}
