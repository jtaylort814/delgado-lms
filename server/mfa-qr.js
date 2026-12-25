// Generate the enrollment image in-process: never send the Cognito secret to a
// QR-code service, persist it, or put it in a navigable HTTP URL.
import QRCode from "qrcode";

const issuer = "Delgado LMS";

export function authenticatorUri(secret, account) {
  if (typeof secret !== "string" || !/^[A-Z2-7]{16,128}$/i.test(secret)) {
    throw new Error("Invalid authenticator setup key.");
  }
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account || "Account")}`;
  return `otpauth://totp/${label}?secret=${encodeURIComponent(secret)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

export async function authenticatorQr(secret, account) {
  return QRCode.toDataURL(authenticatorUri(secret, account), {
    type: "image/png",
    errorCorrectionLevel: "M",
    margin: 4,
    scale: 8,
    color: { dark: "#000000ff", light: "#ffffffff" }
  });
}
