import { randomUUID } from "node:crypto";
import express from "express";
import { config } from "./config.js";
import {
  clearSessionCookie,
  createCognitoLogin,
  createLocalSession,
  exchangeCognitoCode,
  readCookie,
  setSessionCookie,
  verifySession
} from "./auth.js";
import { verifyPassword } from "./database.js";
import {
  archiveQuestion,
  createBank,
  createQuestion,
  deleteQuestion,
  deleteTest,
  duplicateQuestion,
  duplicateTest,
  getTest,
  importQuestionsCsv,
  listBanks,
  listDriverTests,
  listQuestions,
  listTestAttempts,
  listTests,
  publishTest,
  saveTest,
  startTestAttempt,
  submitTestAttempt,
  testPreview,
  updateQuestion
} from "./test-builder.js";

const localLoginWindow = new Map();
const knownApiEndpoints = new Set([
  "/api/health",
  "/api/session",
  "/api/auth/local",
  "/api/auth/logout",
  "/api/auth/cognito/login",
  "/api/auth/cognito/callback"
]);

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function sendError(res, error, status = 400) {
  res.status(status).json({ error: error.message || "Request could not be completed." });
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return sendError(res, new Error("Sign in to continue."), 401);
    if (!roles.includes(req.user.role)) return sendError(res, new Error("You are not authorized to perform this action."), 403);
    next();
  };
}

function validateOrigin(req, res, next) {
  const origin = req.get("origin");
  if (!origin) return next();
  try {
    if (new URL(origin).host !== req.get("host")) {
      return sendError(res, new Error("Cross-origin requests are not allowed."), 403);
    }
  } catch {
    return sendError(res, new Error("Request origin is invalid."), 403);
  }
  return next();
}

function enforceLoginRateLimit(req, res, next) {
  const key = req.ip || req.socket.remoteAddress || "unknown";
  const now = Date.now();
  const record = localLoginWindow.get(key);
  if (record && record.resetAt > now && record.count >= 10) {
    return sendError(res, new Error("Too many sign-in attempts. Try again later."), 429);
  }
  const nextRecord = record && record.resetAt > now ? record : { count: 0, resetAt: now + 10 * 60_000 };
  nextRecord.count += 1;
  localLoginWindow.set(key, nextRecord);
  return next();
}

async function findUser(db, identity) {
  const result = identity.source === "local"
    ? await db.query("SELECT id, email, role, driver_id FROM users WHERE id=$1", [identity.userId])
    : await db.query("SELECT id, email, role, driver_id FROM users WHERE cognito_sub=$1", [identity.cognitoSub]);
  return result.rows[0] || null;
}

async function authenticatedUser(db, req) {
  const token = readCookie(req, config.sessionCookie);
  if (!token) return null;
  let identity;
  try {
    identity = await verifySession(token);
  } catch {
    return null;
  }
  return findUser(db, identity);
}

function mapUser(user) {
  return { id: user.id, email: user.email, role: user.role, driverId: user.driver_id };
}

function validateDriver(input) {
  const name = String(input.name || "").trim();
  const employeeId = String(input.employeeId ?? input.id ?? "").trim().toUpperCase();
  const truckNumber = String(input.truckNumber ?? "").trim();
  const email = String(input.email || "").trim();
  const phone = String(input.phone || "").trim();
  const status = String(input.status || "Active");
  if (!name) throw Object.assign(new Error("Enter a driver name."), { status: 400 });
  if (!employeeId) throw Object.assign(new Error("Enter a driver ID."), { status: 400 });
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Object.assign(new Error("Enter a valid email address."), { status: 400 });
  if (phone && !/^[+]?[0-9\s().-]{7,20}$/.test(phone)) throw Object.assign(new Error("Enter a valid phone number."), { status: 400 });
  if (!["Active", "Inactive"].includes(status)) throw Object.assign(new Error("Status must be Active or Inactive."), { status: 400 });
  return { name, employeeId, truckNumber, email, phone, status };
}

function mapDriver(driver) {
  return {
    id: driver.id,
    employeeId: driver.employee_id,
    name: driver.name,
    truckNumber: driver.truck_number,
    email: driver.email,
    phone: driver.phone,
    status: driver.status
  };
}

async function listDrivers(db) {
  const result = await db.query("SELECT * FROM drivers ORDER BY name, employee_id");
  return result.rows.map(mapDriver);
}

async function createDriverRecord(db, input) {
  const driver = validateDriver(input);
  const id = randomUUID();
  const result = await db.query(
    `INSERT INTO drivers (id, employee_id, name, truck_number, email, phone, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [id, driver.employeeId, driver.name, driver.truckNumber, driver.email, driver.phone, driver.status]
  );
  return mapDriver(result.rows[0]);
}

async function updateDriverRecord(db, driverId, input) {
  const existing = await db.query("SELECT * FROM drivers WHERE id=$1", [driverId]);
  if (!existing.rows[0]) throw Object.assign(new Error("Driver not found."), { status: 404 });
  const driver = validateDriver({ ...existing.rows[0], employeeId: existing.rows[0].employee_id, truckNumber: existing.rows[0].truck_number, ...input });
  const result = await db.query(
    `UPDATE drivers
     SET employee_id=$2, name=$3, truck_number=$4, email=$5, phone=$6, status=$7, updated_at=now()
     WHERE id=$1
     RETURNING *`,
    [driverId, driver.employeeId, driver.name, driver.truckNumber, driver.email, driver.phone, driver.status]
  );
  return mapDriver(result.rows[0]);
}

export function createApp({ db, objectStore, staticPath = config.staticPath }) {
  if (!db) throw new Error("A PostgreSQL-compatible database is required.");
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", process.env.TRUST_PROXY === "true");
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
    );
    next();
  });
  app.use(express.json({ limit: "4mb" }));

  app.get("/api/health", (req, res) => {
    res.json({
      ok: true,
      authMode: config.authMode,
      objectStorage: objectStore?.provider || "local"
    });
  });

  app.post("/api/auth/local", validateOrigin, enforceLoginRateLimit, asyncRoute(async (req, res) => {
    if (config.authMode !== "local") return sendError(res, new Error("Password sign-in is disabled."), 404);
    const email = String(req.body?.email || "").trim();
    const password = String(req.body?.password || "");
    const result = await db.query(
      "SELECT id, email, role, driver_id, password_hash FROM users WHERE lower(email)=lower($1)",
      [email]
    );
    const user = result.rows[0];
    if (!user || !await verifyPassword(password, user.password_hash)) {
      return sendError(res, new Error("Email or password is incorrect."), 401);
    }
    setSessionCookie(res, await createLocalSession(user));
    res.json({ user: mapUser(user) });
  }));

  app.get("/api/auth/cognito/login", (req, res, next) => {
    if (config.authMode !== "cognito") return sendError(res, new Error("Cognito sign-in is not enabled."), 404);
    createCognitoLogin(res).then((url) => res.redirect(302, url)).catch(next);
  });

  app.get("/api/auth/cognito/callback", asyncRoute(async (req, res) => {
    if (config.authMode !== "cognito") return res.redirect("/?authError=sign-in-disabled");
    try {
      const { token, cognitoSub } = await exchangeCognitoCode(
        req.query.code,
        { state: req.query.state, cookie: req.headers.cookie || "" }
      );
      const user = await findUser(db, { source: "cognito", cognitoSub });
      if (!user) throw new Error("This Cognito account has not been granted LMS access.");
      res.setHeader("Set-Cookie", [
        `${config.sessionCookie}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800${process.env.NODE_ENV === "production" ? "; Secure" : ""}`,
        `delgado_oauth=; Path=/api/auth/cognito; HttpOnly; SameSite=Lax; Max-Age=0${process.env.NODE_ENV === "production" ? "; Secure" : ""}`
      ]);
      res.redirect(303, "/");
    } catch (error) {
      res.setHeader("Set-Cookie", "delgado_oauth=; Path=/api/auth/cognito; HttpOnly; SameSite=Lax; Max-Age=0");
      res.redirect(303, `/?authError=${encodeURIComponent(error.message)}`);
    }
  }));

  app.post("/api/auth/logout", validateOrigin, (req, res) => {
    clearSessionCookie(res);
    res.status(204).end();
  });

  app.get("/api/session", asyncRoute(async (req, res) => {
    const user = await authenticatedUser(db, req);
    if (!user) {
      clearSessionCookie(res);
      return sendError(res, new Error("Your session is invalid or has expired."), 401);
    }
    return res.json({ user: mapUser(user) });
  }));

  app.use("/api", validateOrigin, asyncRoute(async (req, res, next) => {
    if (knownApiEndpoints.has(req.path)) return next();
    req.user = await authenticatedUser(db, req);
    if (!req.user) return sendError(res, new Error("Sign in to continue."), 401);
    next();
  }));

  app.get("/api/drivers", requireRole("admin"), asyncRoute(async (req, res) => {
    res.json({ drivers: await listDrivers(db) });
  }));

  app.post("/api/drivers", requireRole("admin"), asyncRoute(async (req, res) => {
    res.status(201).json({ driver: await createDriverRecord(db, req.body || {}) });
  }));

  app.patch("/api/drivers/:driverId", requireRole("admin"), asyncRoute(async (req, res) => {
    res.json({ driver: await updateDriverRecord(db, req.params.driverId, req.body || {}) });
  }));

  app.get("/api/question-banks", requireRole("admin"), asyncRoute(async (req, res) => {
    res.json({ banks: await listBanks(db) });
  }));

  app.post("/api/question-banks", requireRole("admin"), asyncRoute(async (req, res) => {
    res.status(201).json({ bank: await createBank(db, req.body || {}, req.user.id) });
  }));

  app.get("/api/questions", requireRole("admin"), asyncRoute(async (req, res) => {
    res.json({
      questions: await listQuestions(db, {
        bankId: req.query.bankId,
        courseName: req.query.course,
        category: req.query.category,
        type: req.query.type,
        search: req.query.search,
        includeArchived: req.query.includeArchived === "true"
      })
    });
  }));

  app.post("/api/question-banks/:bankId/questions", requireRole("admin"), asyncRoute(async (req, res) => {
    res.status(201).json({ question: await createQuestion(db, req.params.bankId, req.body || {}) });
  }));

  app.post("/api/question-banks/:bankId/import", requireRole("admin"), asyncRoute(async (req, res) => {
    const count = await importQuestionsCsv(db, req.params.bankId, req.body?.csv);
    res.status(201).json({ imported: count });
  }));

  app.patch("/api/questions/:questionId", requireRole("admin"), asyncRoute(async (req, res) => {
    res.json({ question: await updateQuestion(db, req.params.questionId, req.body || {}) });
  }));

  app.post("/api/questions/:questionId/duplicate", requireRole("admin"), asyncRoute(async (req, res) => {
    res.status(201).json({ question: await duplicateQuestion(db, req.params.questionId) });
  }));

  app.post("/api/questions/:questionId/archive", requireRole("admin"), asyncRoute(async (req, res) => {
    res.json({ question: await archiveQuestion(db, req.params.questionId, req.body?.archived !== false) });
  }));

  app.delete("/api/questions/:questionId", requireRole("admin"), asyncRoute(async (req, res) => {
    await deleteQuestion(db, req.params.questionId);
    res.status(204).end();
  }));

  app.get("/api/tests", requireRole("admin"), asyncRoute(async (req, res) => {
    res.json({ tests: await listTests(db) });
  }));

  app.post("/api/tests", requireRole("admin"), asyncRoute(async (req, res) => {
    res.status(201).json({ test: await saveTest(db, req.body || {}, req.user.id) });
  }));

  app.patch("/api/tests/:testId", requireRole("admin"), asyncRoute(async (req, res) => {
    res.json({ test: await saveTest(db, req.body || {}, req.user.id, req.params.testId) });
  }));

  app.post("/api/tests/:testId/duplicate", requireRole("admin"), asyncRoute(async (req, res) => {
    res.status(201).json({ test: await duplicateTest(db, req.params.testId, req.user.id) });
  }));

  app.delete("/api/tests/:testId", requireRole("admin"), asyncRoute(async (req, res) => {
    await deleteTest(db, req.params.testId);
    res.status(204).end();
  }));

  app.post("/api/tests/:testId/preview", requireRole("admin"), asyncRoute(async (req, res) => {
    const test = await getTest(db, req.params.testId);
    res.json({ test, questions: await testPreview(db, test) });
  }));

  app.post("/api/tests/:testId/publish", requireRole("admin"), asyncRoute(async (req, res) => {
    await publishTest(db, req.params.testId);
    res.json({ test: await getTest(db, req.params.testId) });
  }));

  app.get("/api/tests/:testId/attempts", requireRole("admin"), asyncRoute(async (req, res) => {
    res.json({ attempts: await listTestAttempts(db, req.params.testId) });
  }));

  app.get("/api/driver/tests", requireRole("driver"), asyncRoute(async (req, res) => {
    res.json({ tests: await listDriverTests(db, req.user.id) });
  }));

  app.post("/api/driver/tests/:testId/attempts", requireRole("driver"), asyncRoute(async (req, res) => {
    res.status(201).json({ attempt: await startTestAttempt(db, req.user.id, req.params.testId) });
  }));

  app.post("/api/driver/attempts/:attemptId/submit", requireRole("driver"), asyncRoute(async (req, res) => {
    const result = await submitTestAttempt(db, req.user.id, req.params.attemptId, req.body?.answers);
    if (result.expired) return sendError(res, new Error("The time limit has expired; this attempt was recorded as expired."), 410);
    return res.json({ result });
  }));

  app.use("/api", (req, res) => sendError(res, new Error("API route not found."), 404));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.type === "entity.too.large") return sendError(res, new Error("Request exceeds the 4 MB limit."), 413);
    if (error.type === "entity.parse.failed") return sendError(res, new Error("Request body must contain valid JSON."), 400);
    if (error.code === "23503" || error.code === "23505" || error.code === "23514") {
      return sendError(res, new Error("The request conflicts with an existing record or violates a data rule."), 409);
    }
    if (error.status) return sendError(res, error, error.status);
    if (error.message === "Test not found." || error.message === "Question not found." || error.message === "Question bank not found.") {
      return sendError(res, error, 404);
    }
    console.error(`[${randomUUID()}] API error:`, error);
    return sendError(res, new Error("The server could not complete this request."), 500);
  });

  app.use(express.static(staticPath, {
    index: "index.html",
    fallthrough: true,
    setHeaders(res) {
      res.setHeader("Cache-Control", "no-store");
    }
  }));
  app.get("/", (req, res) => res.sendFile("index.html", { root: staticPath }));
  app.use((req, res) => res.status(404).send("Not found"));
  return app;
}
