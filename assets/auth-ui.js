/**
 * Authentication UI Module
 * Handles login, registration, password reset, and MFA flows
 */

export async function renderLoginPage(authMode) {
  const isProduction = authMode !== "local" || !isDevMode();
  const params = new URLSearchParams(window.location.search);
  const sessionTimeout = params.get("sessionTimeout") === "true";
  const authError = params.get("authError");
  
  return `
    <div class="auth-container">
      <div class="auth-background"></div>
      <div class="auth-panel">
        <div class="auth-header">
          <h1>Sign in to the Training Center</h1>
          <p class="auth-tagline">Safety • Compliance • Training</p>
        </div>
        
        <div class="auth-content">
          ${sessionTimeout ? '<div class="notice session-timeout-notice" role="alert">Your session expired due to inactivity. Please sign in again.</div>' : ""}
          ${authError ? `<div class="notice error" role="alert">${escapeHtml(authError)}</div>` : ""}
          ${authMode === "local" ? `<form id="login-form" class="login-form">
            <div class="form-group">
              <label for="email">Email Address or Employee ID</label>
              <input 
                id="email" 
                type="text" 
                name="email" 
                placeholder="youremail@delgadologistics.net or DRV-101"
                required
                autocomplete="username"
                autocapitalize="none"
                spellcheck="false"
              >
            </div>
            
            <div class="form-group">
              <label for="password">Password</label>
              <input 
                id="password" 
                type="password" 
                name="password"
                required
                autocomplete="current-password"
              >
            </div>

            ${!isProduction ? `
            <div class="demo-accounts-notice">
              <p><strong>Demo Accounts (Development Only):</strong></p>
              <ul>
                <li><strong>Admin:</strong> admin@delgado.local / local-only-change-me</li>
                <li><strong>Driver:</strong> driver@delgado.local / local-only-change-me</li>
                <li><strong>Office:</strong> office@delgado.local / local-only-change-me</li>
              </ul>
              <p>Employees sign in with their <strong>employee ID</strong> and the temporary password issued by an administrator.</p>
            </div>
            ` : ''}
            
            <button type="submit" class="btn primary full-width">Sign In</button>
          </form>
          
          <div class="auth-links">
            <a href="#" id="forgot-password-link" class="link">Forgot your password?</a>
          </div>` :
authMode === "cognito" ? `
<a href="/api/auth/cognito/login"
class="btn primary full-width"
style="display:block;text-align:center;">
Sign In with Company Account
</a>` :
`<p class="notice error" role="alert">
Unable to determine the sign-in method. Please refresh.
</p>`}
        </div>
        
        <div class="auth-footer">
          <p class="text-muted">Protected by industry-standard encryption</p>
          ${!isProduction ? '<p class="text-warning">Development Mode - Local Authentication</p>' : ''}
        </div>
      </div>
    </div>
  `;
}

export async function renderForgotPasswordPage() {
  return `
    <div class="auth-container">
      <div class="auth-background"></div>
      <div class="auth-panel">
        <div class="auth-header">
          <div class="auth-logo">
            <img src="assets/Delgado-logo.png" alt="Delgado Logistics">
          </div>
          <h1>Reset Your Password</h1>
          <p class="auth-tagline">Safety • Compliance • Training</p>
        </div>
        
        <div class="auth-content">
          <div id="forgot-step-1" class="form-section">
            <p class="lead">Enter your email address and we'll send you a password reset link.</p>
            <form id="forgot-password-form" class="login-form">
              <div class="form-group">
                <label for="forgot-email">Email Address</label>
                <input 
                  id="forgot-email" 
                  type="email" 
                  name="email"
                  placeholder="your.email@delgado.com"
                  required
                  autocomplete="email"
                >
              </div>
              <button type="submit" class="btn primary full-width">Send Reset Link</button>
            </form>
          </div>
          
          <div id="forgot-step-2" class="form-section" style="display: none;">
            <p class="lead">Check your email for a password reset link. The link can be used once and expires shortly.</p>
            <div id="forgot-dev-link"></div>
          </div>
        </div>
        
        <div class="auth-links">
          <a href="#login" class="link">Back to sign in</a>
        </div>
      </div>
    </div>
  `;
}

function passwordRequirementsList() {
  return `
    <ul class="password-requirements">
      <li>At least 12 characters</li>
      <li>Upper- and lowercase letters</li>
      <li>At least one number and one special character</li>
    </ul>`;
}

export async function renderActivationPage(invitation) {
  return `
    <div class="auth-container">
      <div class="auth-background"></div>
      <div class="auth-panel">
        <div class="auth-header">
          <h1>Activate your account</h1>
          <p class="auth-tagline">Safety • Compliance • Training</p>
        </div>
        <div class="auth-content">
          ${invitation.valid ? `
          <p class="lead">Welcome, ${escapeHtml(invitation.displayName)}. Create a password to activate your ${escapeHtml(invitation.roleName)} account.</p>
          <form id="activation-form" class="login-form" novalidate>
            <div class="form-group">
              <label for="activation-email">Email Address (your username)</label>
              <input id="activation-email" type="email" value="${escapeHtml(invitation.email)}" readonly autocomplete="username">
            </div>
            <div class="form-group">
              <label for="activation-password">Create Password</label>
              <input id="activation-password" type="password" name="password" required autocomplete="new-password" minlength="12">
            </div>
            <div class="form-group">
              <label for="activation-confirm">Confirm Password</label>
              <input id="activation-confirm" type="password" name="confirmPassword" required autocomplete="new-password" minlength="12">
            </div>
            ${passwordRequirementsList()}
            <div id="activation-error" class="form-error" role="alert" aria-live="polite"></div>
            <button type="submit" class="btn primary full-width">Activate Account</button>
          </form>` : `
          <div class="notice error" role="alert">${escapeHtml(invitation.reason || "This activation link is not valid.")}</div>`}
        </div>
        <div class="auth-links">
          <a href="#login" class="link">Back to sign in</a>
        </div>
      </div>
    </div>
  `;
}

/** Shown after signing in with a temporary password: the account must choose its own password first. */
export async function renderPasswordChangePage(user) {
  return `
    <div class="auth-container">
      <div class="auth-background"></div>
      <div class="auth-panel">
        <div class="auth-header">
          <h1>Set a new password</h1>
          <p class="auth-tagline">Safety • Compliance • Training</p>
        </div>
        <div class="auth-content">
          <div class="notice">You signed in as <strong>${escapeHtml(user?.username || user?.email || "")}</strong> with a temporary password. Choose your own password to continue to your training portal.</div>
          <form id="password-change-form" class="login-form" novalidate>
            <div class="form-group">
              <label for="current-password">Temporary password</label>
              <input id="current-password" type="password" name="currentPassword" required autocomplete="current-password">
            </div>
            <div class="form-group">
              <label for="new-password">New Password</label>
              <input id="new-password" type="password" name="newPassword" required autocomplete="new-password" minlength="12">
            </div>
            <div class="form-group">
              <label for="confirm-password">Confirm Password</label>
              <input id="confirm-password" type="password" name="confirmPassword" required autocomplete="new-password" minlength="12">
            </div>
            ${passwordRequirementsList()}
            <div id="password-change-error" class="form-error" role="alert" aria-live="polite"></div>
            <button type="submit" class="btn primary full-width">Save new password</button>
          </form>
        </div>
        <div class="auth-links">
          <a href="#" id="password-change-sign-out" class="link">Sign out</a>
        </div>
      </div>
    </div>
  `;
}

export async function renderResetPasswordPage() {
  return `
    <div class="auth-container">
      <div class="auth-background"></div>
      <div class="auth-panel">
        <div class="auth-header">
          <h1>Choose a new password</h1>
          <p class="auth-tagline">Safety • Compliance • Training</p>
        </div>
        <div class="auth-content">
          <form id="reset-password-form" class="login-form" novalidate>
            <div class="form-group">
              <label for="new-password">New Password</label>
              <input id="new-password" type="password" name="password" required autocomplete="new-password" minlength="12">
            </div>
            <div class="form-group">
              <label for="confirm-password">Confirm Password</label>
              <input id="confirm-password" type="password" name="confirmPassword" required autocomplete="new-password" minlength="12">
            </div>
            ${passwordRequirementsList()}
            <div id="reset-error" class="form-error" role="alert" aria-live="polite"></div>
            <button type="submit" class="btn primary full-width">Reset Password</button>
          </form>
        </div>
        <div class="auth-links">
          <a href="#login" class="link">Back to sign in</a>
        </div>
      </div>
    </div>
  `;
}

export async function renderMFASetupPage(userId) {
  return `
    <div class="auth-container">
      <div class="auth-background"></div>
      <div class="auth-panel">
        <div class="auth-header">
          <div class="auth-logo">
            <img src="assets/Delgado-logo.png" alt="Delgado Logistics">
          </div>
          <h1>Set Up Two-Factor Authentication</h1>
        </div>
        
        <div class="auth-content">
          <div id="mfa-setup-step-1" class="form-section">
            <p class="lead">Enhance your account security with two-factor authentication.</p>
            <div id="mfa-qr-code" class="mfa-qr-container">
              <p class="text-muted">Loading QR code...</p>
            </div>
            <div class="form-group">
              <label for="mfa-secret">Or enter this code manually:</label>
              <code id="mfa-secret" class="secret-code" style="display: none;"></code>
            </div>
            <button type="button" id="mfa-show-manual" class="btn secondary full-width">Show manual entry code</button>
          </div>
          
          <div id="mfa-setup-step-2" class="form-section" style="display: none;">
            <p class="lead">Enter the 6-digit code from your authenticator app:</p>
            <form id="mfa-verify-form" class="login-form">
              <div class="form-group">
                <label for="mfa-code">Verification Code</label>
                <input 
                  id="mfa-code" 
                  type="text"
                  placeholder="000000"
                  inputmode="numeric"
                  pattern="\\d{6}"
                  maxlength="6"
                  required
                >
              </div>
              <button type="submit" class="btn primary full-width">Verify & Enable MFA</button>
            </form>
          </div>
        </div>
      </div>
    </div>
  `;
}

export async function renderMFAVerifyPage() {
  return `
    <div class="auth-container">
      <div class="auth-background"></div>
      <div class="auth-panel">
        <div class="auth-header">
          <div class="auth-logo">
            <img src="assets/Delgado-logo.png" alt="Delgado Logistics">
          </div>
          <h1>Verify Your Identity</h1>
        </div>
        
        <div class="auth-content">
          <form id="mfa-verify-login-form" class="login-form">
            <p class="lead">Enter the 6-digit code from your authenticator app:</p>
            <div class="form-group">
              <label for="mfa-verify-code">Verification Code</label>
              <input 
                id="mfa-verify-code" 
                type="text"
                placeholder="000000"
                inputmode="numeric"
                pattern="\\d{6}"
                maxlength="6"
                required
              >
            </div>
            <button type="submit" class="btn primary full-width">Verify</button>
          </form>
        </div>
      </div>
    </div>
  `;
}

function isDevMode() {
  return localStorage.getItem("__DELGADO_DEV_MODE__") === "true";
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export function setupAuthEventHandlers(handlers) {
  const loginForm = document.getElementById("login-form");
  const forgotForm = document.getElementById("forgot-password-form");
  const resetForm = document.getElementById("reset-password-form");
  const mfaVerifyForm = document.getElementById("mfa-verify-form");
  const mfaVerifyLoginForm = document.getElementById("mfa-verify-login-form");
  const forgotLink = document.getElementById("forgot-password-link");
  const backToLoginLink = document.querySelector('a[href="#login"]');
  const mfaShowManualBtn = document.getElementById("mfa-show-manual");

  if (loginForm) {
    loginForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = document.getElementById("email").value;
      const password = document.getElementById("password").value;
      await handlers.onLogin?.(email, password);
    });
  }

  if (forgotLink) {
    forgotLink.addEventListener("click", (e) => {
      e.preventDefault();
      handlers.onForgotPassword?.();
    });
  }

  if (backToLoginLink) {
    backToLoginLink.addEventListener("click", (e) => {
      e.preventDefault();
      handlers.onBackToLogin?.();
    });
  }

  if (forgotForm) {
    forgotForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = document.getElementById("forgot-email").value;
      await handlers.onRequestPasswordReset?.(email);
    });
  }

  if (resetForm) {
    resetForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const newPassword = document.getElementById("new-password").value;
      const confirmPassword = document.getElementById("confirm-password").value;
      const error = document.getElementById("reset-error");
      if (newPassword !== confirmPassword) {
        if (error) error.textContent = "Passwords do not match.";
        return;
      }
      if (error) error.textContent = "";
      await handlers.onResetPassword?.(newPassword, confirmPassword);
    });
  }

  const activationForm = document.getElementById("activation-form");
  if (activationForm) {
    activationForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const password = document.getElementById("activation-password").value;
      const confirmPassword = document.getElementById("activation-confirm").value;
      const error = document.getElementById("activation-error");
      if (password !== confirmPassword) {
        if (error) error.textContent = "Passwords do not match.";
        return;
      }
      if (error) error.textContent = "";
      await handlers.onActivateAccount?.(password, confirmPassword);
    });
  }

  if (mfaVerifyForm) {
    mfaVerifyForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const code = document.getElementById("mfa-code").value;
      await handlers.onMFAVerifySetup?.(code);
    });
  }

  if (mfaVerifyLoginForm) {
    mfaVerifyLoginForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const code = document.getElementById("mfa-verify-code").value;
      await handlers.onMFAVerifyLogin?.(code);
    });
  }

  if (mfaShowManualBtn) {
    mfaShowManualBtn.addEventListener("click", (e) => {
      e.preventDefault();
      const secretCode = document.getElementById("mfa-secret");
      secretCode.style.display = secretCode.style.display === "none" ? "block" : "none";
    });
  }
}

export function showForgotPasswordStep(step) {
  const step1 = document.getElementById("forgot-step-1");
  const step2 = document.getElementById("forgot-step-2");
  
  if (step1) step1.style.display = step === 1 ? "block" : "none";
  if (step2) step2.style.display = step === 2 ? "block" : "none";
}

export function showMFASetupStep(step) {
  const step1 = document.getElementById("mfa-setup-step-1");
  const step2 = document.getElementById("mfa-setup-step-2");
  
  if (step1) step1.style.display = step === 1 ? "block" : "none";
  if (step2) step2.style.display = step === 2 ? "block" : "none";
}

export function displayMFAQRCode(dataUrl, secret) {
  const qrContainer = document.getElementById("mfa-qr-code");
  if (qrContainer) {
    qrContainer.innerHTML = `<img src="${dataUrl}" alt="Scan with your authenticator app">`;
  }
  
  const secretCode = document.getElementById("mfa-secret");
  if (secretCode) {
    secretCode.textContent = secret;
  }
}
