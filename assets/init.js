// Application initialization module
// Handles backend detection and app initialization

async function checkBackend() {
  try {
    console.log("Checking backend availability at /api/health");
    const health = await fetch("/api/health", { cache: "no-store" });
    console.log("Health check response:", health.ok, health.status);
    if (health.ok) {
      const data = await health.json();
      console.log("Auth mode:", data.authMode);
      
      // If backend is in local auth mode, enable dev mode in frontend
      if (data.authMode === "local") {
        localStorage.setItem("__DELGADO_DEV_MODE__", "true");
        console.log("Dev mode enabled (backend using local auth)");
      } else {
        localStorage.removeItem("__DELGADO_DEV_MODE__");
      }
      
      // Backend is available, initialize auth system
      console.log("Backend available, initializing auth system");
      const { initializeAuth } = await import("./auth-system.js?v=20261219");
      await initializeAuth(data.authMode);
      console.log("Auth system initialized");
      return;
    }
  } catch (error) {
    console.error("Backend check failed:", error);
    // Backend not available, fall through to regular app
  }

  // No backend, use prototype app
  console.log("Using prototype mode (no backend)");
  const { initializeApp } = await import("./app.js?v=20261219");
  initializeApp();
  console.log("LMS initialized in prototype mode");
}

// Start initialization
checkBackend().catch(error => {
  console.error("Failed to initialize application:", error);
  // Show a basic error message to the user
  const main = document.getElementById("main");
  if (main) {
    main.innerHTML = `
      <div class="error-container" style="padding: 2rem; text-align: center;">
        <h1>Application Error</h1>
        <p>Failed to initialize the application. Please refresh the page and try again.</p>
        <details style="margin-top: 1rem; text-align: left;">
          <summary>Error details</summary>
          <pre>${error.message}\n${error.stack}</pre>
        </details>
      </div>
    `;
  }
});
