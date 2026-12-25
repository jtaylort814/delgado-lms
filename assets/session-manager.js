/**
 * Session Manager - Handles inactivity timeouts, session warnings, and cross-tab synchronization
 */

const SESSION_CONFIG = {
  INACTIVITY_TIMEOUT: 30 * 60 * 1000, // 30 minutes in milliseconds
  WARNING_THRESHOLD: 25 * 60 * 1000,  // 25 minutes in milliseconds
  WARNING_DURATION: 5 * 60 * 1000     // 5 minutes countdown in milliseconds
};

let sessionManager = null;
let inactivityTimer = null;
let warningTimer = null;
let countdownTimer = null;
let sessionCheckInterval = null;
let isUserActive = true;
let lastActivityTime = Date.now();

class SessionManager {
  constructor() {
    this.isWarningDisplayed = false;
    this.sessionTimeout = SESSION_CONFIG.INACTIVITY_TIMEOUT;
    this.warningThreshold = SESSION_CONFIG.WARNING_THRESHOLD;
    this.warningDuration = SESSION_CONFIG.WARNING_DURATION;
    this.onSessionTimeout = null;
    this.onWarning = null;
    this.initialize();
  }

  initialize() {
    this.setupActivityListeners();
    this.startSessionMonitoring();
    this.setupCrossTabSync();
    this.startSessionTimer();
  }

  setupActivityListeners() {
    // List of activity events that reset the inactivity timer
    const activityEvents = ['mousedown', 'keydown', 'scroll', 'touchstart', 'click'];
    
    activityEvents.forEach(eventName => {
      document.addEventListener(eventName, () => this.recordActivity(), true);
    });

    // Special handling for video playback
    document.addEventListener('play', () => this.recordActivity(), true);
    document.addEventListener('pause', () => this.recordActivity(), true);
  }

  recordActivity() {
    const now = Date.now();
    // Only reset timer if significant time has passed (prevent event spam)
    if (now - lastActivityTime > 1000) {
      lastActivityTime = now;
      isUserActive = true;
      this.resetInactivityTimer();
      this.dismissWarning();
      this.notifyOtherTabs('activity', { timestamp: now });
    }
  }

  startSessionTimer() {
    inactivityTimer = setTimeout(() => {
      this.showSessionWarning();
    }, this.warningThreshold);
  }

  resetInactivityTimer() {
    clearTimeout(inactivityTimer);
    clearTimeout(warningTimer);
    clearTimeout(countdownTimer);
    this.isWarningDisplayed = false;
    this.startSessionTimer();
  }

  showSessionWarning() {
    if (this.isWarningDisplayed) return;
    this.isWarningDisplayed = true;

    // Show warning dialog
    const dialog = this.createWarningDialog();
    document.body.appendChild(dialog);
    dialog.showModal();

    // Start countdown
    let secondsRemaining = SESSION_CONFIG.WARNING_DURATION / 1000;
    const countdownElement = dialog.querySelector('.session-countdown');

    const updateCountdown = () => {
      const minutes = Math.floor(secondsRemaining / 60);
      const seconds = secondsRemaining % 60;
      countdownElement.textContent = `${minutes}:${seconds.toString().padStart(2, '0')}`;
      secondsRemaining--;

      if (secondsRemaining >= 0) {
        countdownTimer = setTimeout(updateCountdown, 1000);
      } else {
        this.handleSessionTimeout();
      }
    };

    updateCountdown();

    // Set timeout for automatic logout
    warningTimer = setTimeout(() => {
      this.handleSessionTimeout();
    }, this.warningDuration);

    // Notify other tabs
    this.notifyOtherTabs('warning', { timestamp: Date.now() });
  }

  dismissWarning() {
    const dialog = document.querySelector('.session-warning-dialog');
    if (dialog && dialog.open) {
      dialog.close();
      dialog.remove();
      this.isWarningDisplayed = false;
    }
  }

  handleSessionTimeout() {
    this.dismissWarning();
    // Redirect to logout with inactivity message
    if (window.sessionTimeoutHandler) {
      window.sessionTimeoutHandler();
    } else {
      // Fallback: Call API and redirect
      fetch('/api/auth/logout', { method: 'POST' })
        .then(async response => {
          if (!response.ok) throw new Error("Sign-out failed.");
          const result = response.status === 204 ? null : await response.json();
          window.location.assign(result?.logoutUrl || "/?sessionTimeout=true");
        })
        .catch(() => {
          alert("Sign-out could not be completed. Reconnect and use Sign Out before leaving this device.");
        });
    }
  }

  createWarningDialog() {
    const dialog = document.createElement('dialog');
    dialog.className = 'session-warning-dialog';
    dialog.innerHTML = `
      <div class="session-warning-content">
        <h2>Session Expiring Soon</h2>
        <p>Your session will expire due to inactivity in:</p>
        <div class="session-countdown">5:00</div>
        <p class="session-warning-text">Click "Stay Signed In" to continue working, or "Sign Out" to end your session.</p>
        <div class="session-warning-actions">
          <button class="btn" id="stay-signed-in">Stay Signed In</button>
          <button class="btn secondary" id="sign-out-timeout">Sign Out</button>
        </div>
      </div>
    `;

    dialog.querySelector('#stay-signed-in').addEventListener('click', () => {
      dialog.close();
      dialog.remove();
      this.recordActivity();
    });

    dialog.querySelector('#sign-out-timeout').addEventListener('click', () => {
      dialog.close();
      dialog.remove();
      this.handleSessionTimeout();
    });

    // Allow Escape key to dismiss (but doesn't extend session)
    dialog.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        dialog.close();
        dialog.remove();
        this.isWarningDisplayed = false;
      }
    });

    return dialog;
  }

  startSessionMonitoring() {
    // Check session validity every minute
    sessionCheckInterval = setInterval(() => {
      this.checkSessionValidity();
    }, 60 * 1000);
  }

  checkSessionValidity() {
    fetch('/api/session')
      .then(response => {
        if (!response.ok && response.status === 401) {
          // Session no longer valid on server
          this.handleSessionTimeout();
        }
      })
      .catch(() => {
        // Network error, don't invalidate session
      });
  }

  setupCrossTabSync() {
    // Listen for messages from other tabs
    window.addEventListener('storage', (e) => {
      if (e.key === 'delgado-session-event') {
        const event = JSON.parse(e.newValue);
        
        if (event.type === 'activity' && event.tabId !== this.getTabId()) {
          // Another tab had activity, reset our timer
          lastActivityTime = event.data.timestamp;
          this.resetInactivityTimer();
        } else if (event.type === 'logout' && event.tabId !== this.getTabId()) {
          // Another tab logged out, we should too
          this.handleSessionTimeout();
        } else if (event.type === 'warning' && event.tabId !== this.getTabId()) {
          // Another tab showed warning, show it here too
          if (!this.isWarningDisplayed) {
            this.showSessionWarning();
          }
        }
      }
    });
  }

  notifyOtherTabs(eventType, data) {
    try {
      localStorage.setItem('delgado-session-event', JSON.stringify({
        type: eventType,
        tabId: this.getTabId(),
        data,
        timestamp: Date.now()
      }));
    } catch (e) {
      // localStorage might be disabled or full
    }
  }

  getTabId() {
    if (!window.delgadoTabId) {
      window.delgadoTabId = Math.random().toString(36).substr(2, 9);
    }
    return window.delgadoTabId;
  }

  updateSessionConfig(config) {
    if (config.inactivityTimeout) {
      this.sessionTimeout = config.inactivityTimeout;
      SESSION_CONFIG.INACTIVITY_TIMEOUT = config.inactivityTimeout;
    }
    if (config.warningThreshold) {
      this.warningThreshold = config.warningThreshold;
      SESSION_CONFIG.WARNING_THRESHOLD = config.warningThreshold;
    }
    if (config.warningDuration) {
      this.warningDuration = config.warningDuration;
      SESSION_CONFIG.WARNING_DURATION = config.warningDuration;
    }
    // Restart timers with new config
    this.resetInactivityTimer();
  }

  destroy() {
    clearTimeout(inactivityTimer);
    clearTimeout(warningTimer);
    clearTimeout(countdownTimer);
    clearInterval(sessionCheckInterval);
  }
}

export function initializeSessionManager() {
  if (!sessionManager) {
    sessionManager = new SessionManager();
  }
  return sessionManager;
}

export function getSessionManager() {
  return sessionManager;
}

export function destroySessionManager() {
  if (sessionManager) {
    sessionManager.destroy();
    sessionManager = null;
  }
}
