// Pins the demo-account environment for the unit/integration tests before server/config.js loads .env
// (dotenv never overrides variables that are already set). Tests therefore always seed DRV-LOCAL /
// OFFICE-LOCAL fixtures, independent of a developer's local .env (which links the demo driver to DRV-101).
process.env.AUTH_MODE = "local";
process.env.NODE_ENV = process.env.NODE_ENV || "test";
process.env.LOCAL_ADMIN_EMAIL = "admin@delgado.local";
process.env.LOCAL_ADMIN_PASSWORD = "local-only-change-me";
process.env.LOCAL_DRIVER_EMAIL = "driver@delgado.local";
process.env.LOCAL_DRIVER_PASSWORD = "local-only-change-me";
process.env.LOCAL_DRIVER_ID = "DRV-LOCAL";
process.env.LOCAL_DRIVER_NAME = "Demo Driver";
process.env.LOCAL_OFFICE_EMAIL = "office@delgado.local";
process.env.LOCAL_OFFICE_PASSWORD = "local-only-change-me";
process.env.LOCAL_OFFICE_EMPLOYEE_ID = "OFFICE-LOCAL";
// Many tests sign in from the same address; keep the limiter from interfering.
process.env.LOGIN_RATE_LIMIT = process.env.LOGIN_RATE_LIMIT || "500";
process.env.ACCOUNT_LINK_RATE_LIMIT = process.env.ACCOUNT_LINK_RATE_LIMIT || "500";
