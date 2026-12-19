export const STORAGE_KEY = "delgado-lms-state-v2";

export function normalizePhone(value) {
  return String(value || "").replace(/\D/g, "");
}

export function formatPhone(value) {
  const digits = normalizePhone(value);
  if (!digits) return "";
  if (digits.length < 4) return `(${digits}`;
  if (digits.length < 7) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

export function normalizeHireDate(value) {
  const text = String(value || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const [year, month, day] = text.split("-").map(Number);
    const date = new Date(year, month - 1, day);
    if (date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day) return text;
    return "";
  }
  const match = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) return "";
  const month = Number(match[1]);
  const day = Number(match[2]);
  const year = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return "";
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function formatHireDate(value) {
  const normalized = normalizeHireDate(value);
  if (!normalized) return "";
  const [year, month, day] = normalized.split("-");
  return `${month}/${day}/${year}`;
}

// Personnel counting shared by the prototype dashboard and the server dashboard so both agree with the
// Drivers and Office Employees directories: one person per employee ID (case-insensitive), deleted and
// retired records excluded, and only "Active" personnel counted as active. Administrator accounts are
// not personnel records and are never passed in.
export function summarizePersonnel(records = []) {
  const seen = new Set();
  let active = 0;
  for (const record of records) {
    if (!record || record.deletedAt) continue;
    const key = String(record.employeeId || record.id || "").trim().toUpperCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (record.status === "Active") active += 1;
  }
  return { total: seen.size, active, inactive: seen.size - active };
}

const DAY = 86_400_000;

function isoDate(date) {
  return date.toISOString().slice(0, 10);
}

function dateFromToday(days, now = new Date()) {
  return isoDate(new Date(now.getTime() + days * DAY));
}

function makeContent(id, title, type, required = true) {
  return {
    id,
    title,
    type,
    required,
    fileId: "",
    fileName: "",
    mimeType: "",
    size: 0,
    source: "inline"
  };
}

export function createInitialState(now = new Date()) {
  const today = isoDate(now);
  const courses = [
    {
      id: "COURSE-001",
      title: "Hours of Service Essentials",
      category: "Compliance",
      duration: 18,
      description: "Recognize duty-status rules and avoid common log errors.",
      lesson: "A driver must accurately record all on-duty and off-duty time. Before a trip, confirm your available hours, inspect your log, and resolve discrepancies before the end of the day.",
      resourceUrl: "",
      acknowledgment: true,
      passThreshold: 80,
      maxAttempts: 3,
      expirationDays: 365,
      content: [makeContent("CONTENT-001", "Hours of Service lesson", "text")],
      questions: [
        { prompt: "When should a driver review their hours?", options: ["Only at month-end", "Before a trip and throughout the duty day", "After a roadside inspection"], answer: 1 },
        { prompt: "What should you do with a log discrepancy?", options: ["Correct it before the end of the day", "Ignore it if the trip was short", "Ask a dispatcher to invent a value"], answer: 0 }
      ]
    },
    {
      id: "COURSE-002",
      title: "Defensive Driving",
      category: "Safety",
      duration: 22,
      description: "Build a safe space around the vehicle and anticipate hazards.",
      lesson: "Maintain a following distance that gives you time to respond. Scan intersections, mirrors, and blind spots continuously, and reduce speed before hazards rather than braking abruptly.",
      resourceUrl: "",
      acknowledgment: true,
      passThreshold: 80,
      maxAttempts: 3,
      expirationDays: 365,
      content: [makeContent("CONTENT-002", "Defensive Driving lesson", "text")],
      questions: [
        { prompt: "A defensive driver should primarily:", options: ["React after a hazard appears", "Anticipate hazards and create space", "Match the vehicle ahead"], answer: 1 },
        { prompt: "When approaching a potential hazard:", options: ["Speed up to clear it", "Reduce speed early", "Use the horn instead of braking"], answer: 1 }
      ]
    },
    {
      id: "COURSE-003",
      title: "Cargo Securement",
      category: "Operations",
      duration: 16,
      description: "Inspect load restraints and recognize shifting cargo.",
      lesson: "Inspect cargo and securement devices before departure and after the first 50 miles. Stop and inspect again whenever a change in handling or road conditions could affect the load.",
      resourceUrl: "",
      acknowledgment: false,
      passThreshold: 75,
      maxAttempts: 3,
      expirationDays: 365,
      content: [makeContent("CONTENT-003", "Cargo Securement lesson", "text")],
      questions: [
        { prompt: "When should securement be inspected after departure?", options: ["Within the first 50 miles", "Only at delivery", "Once per week"], answer: 0 },
        { prompt: "A damaged tie-down should be:", options: ["Used if it still holds", "Removed from service", "Tied in a knot"], answer: 1 }
      ]
    },
    {
      id: "COURSE-004",
      title: "Winter Road Awareness",
      category: "Safety",
      duration: 14,
      description: "Adjust speed, spacing, and planning for winter conditions.",
      lesson: "Check weather and road reports before departure. Increase following distance, brake gently, avoid sudden steering, and never assume an icy-looking surface is safe.",
      resourceUrl: "",
      acknowledgment: true,
      passThreshold: 80,
      maxAttempts: 3,
      expirationDays: 365,
      content: [makeContent("CONTENT-004", "Winter Road Awareness lesson", "text")],
      questions: [
        { prompt: "On slick roads, following distance should:", options: ["Decrease", "Remain unchanged", "Increase"], answer: 2 },
        { prompt: "If traction is lost:", options: ["Steer and brake abruptly", "Make smooth corrections", "Accelerate through it"], answer: 1 }
      ]
    },
    {
      id: "COURSE-005",
      title: "Fatigue Recognition",
      category: "Wellbeing",
      duration: 12,
      description: "Identify fatigue warning signs and use safe stop decisions.",
      lesson: "Fatigue impairs attention and reaction time. If you notice drifting, missed exits, or heavy eyelids, stop in a safe location and follow company fatigue reporting procedures.",
      resourceUrl: "",
      acknowledgment: true,
      passThreshold: 80,
      maxAttempts: 3,
      expirationDays: 365,
      content: [makeContent("CONTENT-005", "Fatigue Recognition lesson", "text")],
      questions: [
        { prompt: "Which is a fatigue warning sign?", options: ["Missing an exit", "Smooth lane control", "Clear focus"], answer: 0 },
        { prompt: "A fatigued driver should:", options: ["Open a window and continue", "Use caffeine only", "Stop safely and report it"], answer: 2 }
      ]
    },
    {
      id: "COURSE-006",
      title: "Incident Reporting",
      category: "Compliance",
      duration: 20,
      description: "Document an incident without delaying emergency response.",
      lesson: "Protect life and property first, then notify the appropriate contact. Preserve scene information, avoid admitting fault, and submit factual records as soon as practical.",
      resourceUrl: "",
      acknowledgment: false,
      passThreshold: 75,
      maxAttempts: 3,
      expirationDays: 365,
      content: [makeContent("CONTENT-006", "Incident Reporting lesson", "text")],
      questions: [
        { prompt: "After an incident, the first priority is:", options: ["Protect life and property", "Take social media photos", "Complete paperwork"], answer: 1 },
        { prompt: "Incident notes should be:", options: ["Factual and objective", "Speculative", "Written by a bystander"], answer: 0 }
      ]
    }
  ];
  courses.forEach((course) => { course.audience = course.audience || "Both"; });
  return {
    version: 2,
    initializedAt: now.toISOString(),
    notificationTemplates: [
      { id: "template-assignment", notificationType: "assignment", name: "New assignment", subject: "Delgado Logistics: New training assignment", body: "Hello {{driverName}}, you have been assigned {{courseName}} on {{assignmentDate}}. Due date: {{dueDate}}. Log in: {{lmsLoginLink}}", enabled: true, reminders: [] },
      { id: "template-upcoming", notificationType: "upcoming", name: "Upcoming due date", subject: "Delgado Logistics: Training deadline approaching", body: "Hello {{driverName}}, {{courseName}} is due on {{dueDate}}. Log in: {{lmsLoginLink}}", enabled: true, reminders: [{ amount: 3, unit: "days", recurring: false }] },
      { id: "template-overdue", notificationType: "overdue", name: "Overdue assignment", subject: "Delgado Logistics: Overdue training", body: "Hello {{driverName}}, {{courseName}} was due on {{dueDate}}. Log in: {{lmsLoginLink}}", enabled: true, reminders: [{ amount: 1, unit: "days", recurring: true }] },
      { id: "template-completion", notificationType: "completion", name: "Course completion", subject: "Delgado Logistics: Training completed", body: "Hello {{driverName}}, you successfully completed {{courseName}} on {{assignmentDate}}.", enabled: true, reminders: [] }
    ],
    notificationOutbox: [],
    officeEmployees: [
      { id: "EMP-101", employeeId: "EMP-101", firstName: "Sam", lastName: "Taylor", email: "sam.taylor@example.com", phone: "5555550110", jobTitle: "Dispatcher", department: "Operations", hireDate: "2023-04-10", status: "Active" },
      { id: "EMP-102", employeeId: "EMP-102", firstName: "Morgan", lastName: "Patel", email: "morgan.patel@example.com", phone: "5555550111", jobTitle: "Safety Coordinator", department: "Safety", hireDate: "2022-08-15", status: "Active" },
      { id: "EMP-103", employeeId: "EMP-103", firstName: "Casey", lastName: "Nguyen", email: "casey.nguyen@example.com", phone: "5555550112", jobTitle: "Accountant", department: "Finance", hireDate: "2024-01-08", status: "Inactive" }
    ],
    drivers: [
      { id: "DRV-101", name: "Avery Morgan", status: "Active", truckNumber: "", email: "", phone: "" },
      { id: "DRV-204", name: "Jordan Lee", status: "Active", truckNumber: "", email: "", phone: "" },
      { id: "DRV-318", name: "Taylor Brooks", status: "Active", truckNumber: "", email: "", phone: "" },
      { id: "DRV-427", name: "Riley Davis", status: "Inactive", truckNumber: "", email: "", phone: "" }
    ],
    courses,
    assignments: [
      { id: "ASN-001", driverId: "DRV-101", courseId: "COURSE-001", dueDate: dateFromToday(-2, now), expirationDate: dateFromToday(363, now), status: "Open", assignedAt: today, remedialReason: "", recurrence: "none", progress: { content: {}, lastContentId: "", updatedAt: "" } },
      { id: "ASN-002", driverId: "DRV-101", courseId: "COURSE-002", dueDate: dateFromToday(7, now), expirationDate: dateFromToday(372, now), status: "Open", assignedAt: today, remedialReason: "", recurrence: "none", progress: { content: {}, lastContentId: "", updatedAt: "" } },
      { id: "ASN-003", driverId: "DRV-204", courseId: "COURSE-001", dueDate: dateFromToday(4, now), expirationDate: dateFromToday(369, now), status: "Open", assignedAt: today, remedialReason: "", recurrence: "none", progress: { content: {}, lastContentId: "", updatedAt: "" } },
      { id: "ASN-004", driverId: "DRV-204", courseId: "COURSE-003", dueDate: dateFromToday(-1, now), expirationDate: dateFromToday(364, now), status: "Completed", assignedAt: today, completedAt: today, score: 100, acknowledgedAt: today, remedialReason: "", recurrence: "none", progress: { content: { "CONTENT-003": { percent: 100, completed: true } }, lastContentId: "CONTENT-003", updatedAt: today } },
      { id: "ASN-005", driverId: "DRV-318", courseId: "COURSE-004", dueDate: dateFromToday(10, now), expirationDate: dateFromToday(375, now), status: "Open", assignedAt: today, remedialReason: "", recurrence: "none", progress: { content: {}, lastContentId: "", updatedAt: "" } },
      { id: "ASN-006", driverId: "DRV-318", courseId: "COURSE-005", dueDate: dateFromToday(1, now), expirationDate: dateFromToday(366, now), status: "Open", assignedAt: today, remedialReason: "", recurrence: "none", progress: { content: {}, lastContentId: "", updatedAt: "" } },
      { id: "ASN-007", driverId: "DRV-427", courseId: "COURSE-006", dueDate: dateFromToday(14, now), expirationDate: dateFromToday(379, now), status: "Open", assignedAt: today, remedialReason: "", recurrence: "none", progress: { content: {}, lastContentId: "", updatedAt: "" } },
      { id: "ASN-008", driverId: "DRV-427", courseId: "COURSE-002", dueDate: dateFromToday(20, now), expirationDate: dateFromToday(385, now), status: "Open", assignedAt: today, remedialReason: "", recurrence: "none", progress: { content: {}, lastContentId: "", updatedAt: "" } }
    ],
    attempts: [
      { id: "ATT-001", assignmentId: "ASN-004", attemptedAt: today, score: 100, passed: true, answers: [0, 1] }
    ],
    activity: [
      { id: "ACT-001", at: now.toISOString(), action: "Demo initialized", detail: "Synthetic records loaded" }
    ]
  };
}

export function loadState(storage, fallback = createInitialState()) {
  const raw = storage.getItem(STORAGE_KEY);
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.version !== 2) throw new Error("Unsupported demo state");
    parsed.notificationTemplates = parsed.notificationTemplates || createInitialState().notificationTemplates;
    parsed.notificationOutbox = parsed.notificationOutbox || [];
    parsed.officeEmployees = parsed.officeEmployees || [];
    parsed.officeEmployees = parsed.officeEmployees.map((employee) => ({
      ...employee,
      phone: normalizePhone(employee.phone),
      hireDate: normalizeHireDate(employee.hireDate)
    }));
    parsed.courses = (parsed.courses || []).map((course) => ({ ...course, audience: course.audience || "Both" }));
    parsed.drivers = (parsed.drivers || []).map((driver) => ({
      ...driver,
      truckNumber: driver.truckNumber ?? "",
      email: driver.email ?? "",
      phone: normalizePhone(driver.phone)
    }));
    return parsed;
  } catch {
    return fallback;
  }
}

export function saveState(storage, state) {
  storage.setItem(STORAGE_KEY, JSON.stringify(state));
}

export function addActivity(state, action, detail, now = new Date()) {
  state.activity.unshift({
    id: `ACT-${Date.now()}-${state.activity.length}`,
    at: now.toISOString(),
    action,
    detail
  });
  state.activity = state.activity.slice(0, 100);
}

export function hasOpenAssignment(state, driverId, courseId) {
  return state.assignments.some((assignment) =>
    assignment.driverId === driverId &&
    assignment.courseId === courseId &&
    !["Completed", "Failed", "Expired"].includes(assignment.status)
  );
}

function nextId(items, prefix) {
  const highest = items.reduce((max, item) => {
    const match = item.id?.match(new RegExp(`^${prefix}-(\\d+)$`));
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return `${prefix}-${String(highest + 1).padStart(3, "0")}`;
}

function addDays(date, days) {
  const value = new Date(`${date}T00:00:00`);
  value.setDate(value.getDate() + days);
  return isoDate(value);
}

export function createAssignment(state, input, now = new Date()) {
  if (!state.drivers.some((driver) => driver.id === input.driverId)) throw new Error("Choose a valid demo driver.");
  const course = state.courses.find((item) => item.id === input.courseId);
  if (!course) throw new Error("Choose a valid course.");
  if (!input.dueDate) throw new Error("Choose a due date.");
  if (hasOpenAssignment(state, input.driverId, input.courseId)) {
    throw new Error("This driver already has an open assignment for that course.");
  }
  const assignment = {
    id: nextId(state.assignments, "ASN"),
    driverId: input.driverId,
    courseId: input.courseId,
    dueDate: input.dueDate,
    expirationDate: input.expirationDate || addDays(input.dueDate, course.expirationDays || 365),
    status: "Open",
    assignedAt: isoDate(now),
    remedialReason: input.remedialReason?.trim() || "",
    recurrence: input.recurrence || "none",
    progress: { content: {}, lastContentId: "", updatedAt: "" }
  };
  state.assignments.push(assignment);
  addActivity(state, "Training assigned", `${input.driverId} → ${course.title}`, now);
  return assignment;
}

export function createBulkAssignments(state, input, now = new Date()) {
  const driverIds = [...new Set(input.driverIds || [])];
  const courseIds = [...new Set(input.courseIds || [])];
  if (!driverIds.length) throw new Error("Select at least one active driver.");
  if (!courseIds.length) throw new Error("Select at least one training course.");
  if (!input.dueDate) throw new Error("Choose a training deadline.");
  const successful = [];
  const skipped = [];
  const failed = [];
  for (const driverId of driverIds) {
    const driver = state.drivers.find((item) => item.id === driverId);
    if (!driver || driver.status !== "Active") {
      skipped.push({ driverId, reason: "Inactive or unknown driver" });
      continue;
    }
    for (const courseId of courseIds) {
      try {
        const assignment = createAssignment(state, { driverId, courseId, dueDate: input.dueDate }, now);
        successful.push({ driverId, courseId, assignmentId: assignment.id });
      } catch (error) {
        if (/already has an open assignment/.test(error.message)) {
          skipped.push({ driverId, courseId, reason: "Active assignment already exists" });
        } else {
          failed.push({ driverId, courseId, reason: error.message });
        }
      }
    }
  }
  return { successful, skipped, failed,
    summary: { successful: successful.length, skipped: skipped.length, failed: failed.length } };
}

export function createOfficeEmployeeAssignment(state, input, now = new Date()) {
  const employee = state.officeEmployees.find((item) =>
    item.id === input.officeEmployeeId || item.employeeId === input.officeEmployeeId);
  if (!employee) throw new Error("Choose a valid office employee.");
  if (employee.status !== "Active") throw new Error("Inactive office employees cannot receive new assignments.");
  const course = state.courses.find((item) => item.id === input.courseId);
  if (!course) throw new Error("Choose a valid course.");
  if (!["Office Employees", "Both"].includes(course.audience || "Both")) throw new Error("This course is not available to office employees.");
  if (!input.dueDate) throw new Error("Choose a due date.");
  if (state.assignments.some((assignment) =>
    assignment.officeEmployeeId === employee.id &&
    assignment.courseId === course.id &&
    !["Completed", "Failed", "Expired"].includes(assignment.status))) {
    throw new Error("This employee already has an open assignment for that course.");
  }
  const assignment = {
    id: nextId(state.assignments, "ASN"),
    officeEmployeeId: employee.id,
    courseId: course.id,
    dueDate: input.dueDate,
    expirationDate: input.expirationDate || addDays(input.dueDate, course.expirationDays || 365),
    status: "Open",
    assignedAt: isoDate(now),
    remedialReason: input.remedialReason?.trim() || "",
    recurrence: input.recurrence || "none",
    progress: { content: {}, lastContentId: "", updatedAt: "" }
  };
  state.assignments.push(assignment);
  addActivity(state, "Office employee training assigned", `${employee.id} → ${course.title}`, now);
  return assignment;
}

export function createBulkOfficeAssignments(state, input, now = new Date()) {
  let employeeIds = [...new Set(input.officeEmployeeIds || [])];
  if (input.department) {
    employeeIds = state.officeEmployees
      .filter((employee) => employee.department === input.department)
      .map((employee) => employee.id);
  }
  const courseIds = [...new Set(input.courseIds || [])];
  if (!employeeIds.length) throw new Error("Select at least one active office employee or department.");
  if (!courseIds.length) throw new Error("Select at least one training course.");
  if (!input.dueDate) throw new Error("Choose a training deadline.");
  const successful = [];
  const skipped = [];
  const failed = [];
  for (const officeEmployeeId of employeeIds) {
    for (const courseId of courseIds) {
      try {
        const assignment = createOfficeEmployeeAssignment(state, { officeEmployeeId, courseId, dueDate: input.dueDate, expirationDate: input.expirationDate }, now);
        successful.push({ officeEmployeeId, courseId, assignmentId: assignment.id });
      } catch (error) {
        if (/already has an open|Inactive/.test(error.message)) {
          skipped.push({ officeEmployeeId, courseId, reason: error.message });
        } else {
          failed.push({ officeEmployeeId, courseId, reason: error.message });
        }
      }
    }
  }
  return { successful, skipped, failed, summary: { successful: successful.length, skipped: skipped.length, failed: failed.length } };
}

export function scoreAnswers(course, answers) {
  const correct = course.questions.reduce((total, question, index) =>
    total + (answers[index] === question.answer ? 1 : 0), 0);
  const score = course.questions.length ? Math.round(correct / course.questions.length * 100) : 0;
  return { score, passed: score >= course.passThreshold };
}

export function requiredContentComplete(state, assignment) {
  const course = state.courses.find((item) => item.id === assignment.courseId);
  if (!course) return false;
  return course.content.filter((item) => item.required).every((item) =>
    assignment.progress?.content?.[item.id]?.completed === true
  );
}

export function updateContentProgress(state, assignmentId, contentId, percent, now = new Date()) {
  const assignment = state.assignments.find((item) => item.id === assignmentId);
  const course = assignment && state.courses.find((item) => item.id === assignment.courseId);
  const content = course?.content.find((item) => item.id === contentId);
  if (!assignment || !content) throw new Error("Training content not found.");
  const bounded = Math.min(100, Math.max(0, Number(percent) || 0));
  const previous = assignment.progress?.content?.[contentId]?.percent || 0;
  assignment.progress ||= { content: {}, lastContentId: "", updatedAt: "" };
  assignment.progress.content ||= {};
  assignment.progress.content[contentId] = {
    percent: Math.max(previous, bounded),
    completed: Math.max(previous, bounded) >= 100,
    updatedAt: now.toISOString()
  };
  assignment.progress.lastContentId = contentId;
  assignment.progress.updatedAt = now.toISOString();
  return assignment.progress.content[contentId];
}

function scheduleRecurrence(state, assignment, now) {
  if (assignment.recurrence === "none") return;
  const days = { monthly: 30, quarterly: 90, annually: 365 }[assignment.recurrence];
  if (!days) return;
  const dueDate = addDays(assignment.dueDate, days);
  const recurrenceAssignment = {
    id: nextId(state.assignments, "ASN"),
    driverId: assignment.driverId,
    courseId: assignment.courseId,
    dueDate,
    expirationDate: addDays(dueDate, 365),
    status: "Open",
    assignedAt: isoDate(now),
    remedialReason: "",
    recurrence: assignment.recurrence,
    progress: { content: {}, lastContentId: "", updatedAt: "" }
  };
  state.assignments.push(recurrenceAssignment);
  addActivity(state, "Recurring training scheduled", `${assignment.driverId} → ${assignment.courseId} due ${dueDate}`, now);
}

function scheduleRemedial(state, assignment, now) {
  if (hasOpenAssignment(state, assignment.driverId, assignment.courseId)) return;
  const course = state.courses.find((item) => item.id === assignment.courseId);
  const remedial = {
    id: nextId(state.assignments, "ASN"),
    driverId: assignment.driverId,
    courseId: assignment.courseId,
    dueDate: addDays(isoDate(now), 7),
    expirationDate: addDays(isoDate(now), 30),
    status: "Open",
    assignedAt: isoDate(now),
    remedialReason: "Automatic remedial assignment after assessment failure",
    recurrence: "none",
    progress: { content: {}, lastContentId: "", updatedAt: "" }
  };
  state.assignments.push(remedial);
  addActivity(state, "Remedial training assigned", `${assignment.driverId} → ${course?.title || assignment.courseId}`, now);
}

export function submitAttempt(state, assignmentId, answers, acknowledged, now = new Date()) {
  const assignment = state.assignments.find((item) => item.id === assignmentId);
  if (!assignment) throw new Error("Assignment not found.");
  const course = state.courses.find((item) => item.id === assignment.courseId);
  if (!course) throw new Error("Course not found.");
  if (!requiredContentComplete(state, assignment)) throw new Error("Complete all required training content before taking the assessment.");
  if (answers.length !== course.questions.length) throw new Error("Answer every question.");
  if (course.acknowledgment && !acknowledged) throw new Error("Acknowledgment is required.");
  const attempts = state.attempts.filter((item) => item.assignmentId === assignmentId);
  if (attempts.length >= course.maxAttempts) throw new Error(`The maximum of ${course.maxAttempts} attempts has been reached.`);

  const result = scoreAnswers(course, answers);
  const attempt = {
    id: nextId(state.attempts, "ATT"),
    assignmentId,
    attemptedAt: now.toISOString(),
    score: result.score,
    passed: result.passed,
    answers
  };
  state.attempts.push(attempt);
  if (result.passed) {
    assignment.status = "Completed";
    assignment.completedAt = isoDate(now);
    assignment.score = result.score;
    assignment.acknowledgedAt = course.acknowledgment ? isoDate(now) : "";
    scheduleRecurrence(state, assignment, now);
  } else if (attempts.length + 1 >= course.maxAttempts) {
    assignment.status = "Failed";
    scheduleRemedial(state, assignment, now);
  }
  addActivity(state, result.passed ? "Training completed" : "Quiz attempt failed", `${assignmentId}: ${result.score}%`, now);
  return { attempt, assignment };
}

export function createCourse(state, input, now = new Date()) {
  const course = {
    id: nextId(state.courses, "COURSE"),
    ...courseProperties(input)
  };
  state.courses.push(course);
  addActivity(state, "Course created", course.title, now);
  return course;
}

function courseProperties(input) {
  if (!input.title?.trim()) throw new Error("Enter a course title.");
  if (!input.description?.trim()) throw new Error("Enter a course description.");
  if (!Array.isArray(input.content) || input.content.length === 0) throw new Error("Add at least one training content item.");
  if (!Array.isArray(input.questions) || input.questions.length === 0) throw new Error("Add at least one assessment question.");
  for (const question of input.questions) {
    if (!question.prompt?.trim() || !Array.isArray(question.options) || question.options.length < 2 || question.options.some((option) => !option?.trim())) {
      throw new Error("Complete every assessment question and option.");
    }
  }
  return {
    title: input.title.trim(),
    audience: ["Drivers", "Office Employees", "Both"].includes(input.audience) ? input.audience : "Both",
    category: input.category?.trim() || "General",
    duration: Number(input.duration) || 10,
    description: input.description.trim(),
    lesson: input.lesson?.trim() || "",
    resourceUrl: "",
    acknowledgment: Boolean(input.acknowledgment),
    passThreshold: Math.min(100, Math.max(1, Number(input.passThreshold) || 80)),
    maxAttempts: Math.min(10, Math.max(1, Number(input.maxAttempts) || 3)),
    expirationDays: Math.min(3650, Math.max(1, Number(input.expirationDays) || 365)),
    content: input.content.map((item, index) => ({
      id: item.id || `CONTENT-${Date.now()}-${index}`,
      title: item.title.trim(),
      type: item.type,
      required: item.required !== false,
      fileId: item.fileId || "",
      fileName: item.fileName || "",
      mimeType: item.mimeType || "",
      size: Number(item.size) || 0,
      source: item.source || "inline"
    })),
    questions: input.questions.map((question) => ({
      prompt: question.prompt.trim(),
      options: question.options.map((option) => option.trim()),
      answer: Number(question.answer)
    }))
  };
}

export function updateCourse(state, courseId, input, now = new Date()) {
  const course = state.courses.find((item) => item.id === courseId);
  if (!course) throw new Error("Course not found.");
  const properties = courseProperties(input);
  properties.resourceUrl = course.resourceUrl || "";
  const retainedFileIds = new Set(properties.content.map((item) => item.fileId).filter(Boolean));
  const removedFileIds = course.content
    .filter((item) => item.fileId && !retainedFileIds.has(item.fileId))
    .map((item) => item.fileId);
  Object.assign(course, properties);
  addActivity(state, "Course updated", course.title, now);
  return { course, removedFileIds };
}

export function createDriver(state, input, now = new Date()) {
  const name = input.name?.trim();
  const id = input.id?.trim().toUpperCase();
  if (!name || !id) throw new Error("Enter a fictional driver name and driver ID.");
  if (state.drivers.some((driver) => driver.id === id)) throw new Error("That demo employee ID already exists.");
  const truckNumber = String(input.truckNumber ?? "").trim();
  const email = input.email?.trim() || "";
  const phoneInput = String(input.phone || "").trim();
  const phone = normalizePhone(phoneInput);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid email address.");
  if (phoneInput && phone.length !== 10) throw new Error("US phone numbers must contain exactly 10 digits.");
  const driver = { id, name, status: "Active", truckNumber, email, phone };
  state.drivers.push(driver);
  addActivity(state, "Demo driver added", `${name} (${id})`, now);
  return driver;
}

export function updateDriver(state, driverId, input, now = new Date()) {
  const driver = state.drivers.find((item) => item.id === driverId);
  if (!driver) throw new Error("Driver not found.");
  const name = input.name?.trim();
  if (!name) throw new Error("Enter a fictional driver name.");
  const email = input.email?.trim() || "";
  const phoneInput = String(input.phone || "").trim();
  const phone = normalizePhone(phoneInput);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid email address.");
  if (phoneInput && phone.length !== 10) throw new Error("US phone numbers must contain exactly 10 digits.");
  Object.assign(driver, {
    name,
    truckNumber: String(input.truckNumber ?? "").trim(),
    email,
    phone,
    status: input.status || driver.status
  });
  addActivity(state, "Driver updated", `${driver.name} (${driver.id})`, now);
  return driver;
}

export function createOfficeEmployee(state, input, now = new Date()) {
  const id = String(input.employeeId || input.id || "").trim().toUpperCase();
  const firstName = String(input.firstName || "").trim();
  const lastName = String(input.lastName || "").trim();
  const email = String(input.email || "").trim();
  const phoneInput = String(input.phone || "").trim();
  const phone = normalizePhone(phoneInput);
  if (!id || !firstName || !lastName) throw new Error("Enter an employee ID, first name, and last name.");
  if (state.officeEmployees.some((employee) => employee.id === id || employee.employeeId === id)) throw new Error("That employee ID already exists.");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid email address.");
  if (phoneInput && phone.length !== 10) throw new Error("US phone numbers must contain exactly 10 digits.");
  const hireDate = normalizeHireDate(input.hireDate);
  if (String(input.hireDate || "").trim() && !hireDate) throw new Error("Enter a valid hire date.");
  const employee = {
    id,
    employeeId: id,
    firstName,
    lastName,
    email,
    phone,
    jobTitle: String(input.jobTitle || "").trim(),
    department: String(input.department || "").trim(),
    hireDate,
    status: ["Active", "Inactive"].includes(input.status) ? input.status : "Active"
  };
  state.officeEmployees.push(employee);
  addActivity(state, "Office employee added", `${firstName} ${lastName} (${id})`, now);
  return employee;
}

export function updateOfficeEmployee(state, employeeId, input, now = new Date()) {
  const employee = state.officeEmployees.find((item) => item.id === employeeId || item.employeeId === employeeId);
  if (!employee) throw new Error("Office employee not found.");
  const firstName = String(input.firstName || "").trim();
  const lastName = String(input.lastName || "").trim();
  const email = String(input.email || "").trim();
  const phoneInput = String(input.phone || "").trim();
  const phone = normalizePhone(phoneInput);
  if (!firstName || !lastName) throw new Error("Enter a first name and last name.");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid email address.");
  if (phoneInput && phone.length !== 10) throw new Error("US phone numbers must contain exactly 10 digits.");
  const hireDate = normalizeHireDate(input.hireDate ?? employee.hireDate);
  if (String(input.hireDate ?? employee.hireDate).trim() && !hireDate) throw new Error("Enter a valid hire date.");
  Object.assign(employee, {
    firstName,
    lastName,
    email,
    phone,
    jobTitle: String(input.jobTitle || "").trim(),
    department: String(input.department || "").trim(),
    hireDate,
    status: ["Active", "Inactive"].includes(input.status) ? input.status : employee.status
  });
  addActivity(state, "Office employee updated", `${employee.firstName} ${employee.lastName} (${employee.id})`, now);
  return employee;
}

export function deactivateOfficeEmployee(state, employeeId, now = new Date()) {
  const employee = state.officeEmployees.find((item) => item.id === employeeId || item.employeeId === employeeId);
  if (!employee) throw new Error("Office employee not found.");
  employee.status = "Inactive";
  addActivity(state, "Office employee deactivated", `${employee.firstName} ${employee.lastName} (${employee.id})`, now);
  return employee;
}

export function reactivateOfficeEmployee(state, employeeId, now = new Date()) {
  const employee = state.officeEmployees.find((item) => item.id === employeeId || item.employeeId === employeeId);
  if (!employee) throw new Error("Office employee not found.");
  employee.status = "Active";
  addActivity(state, "Office employee reactivated", `${employee.firstName} ${employee.lastName} (${employee.id})`, now);
  return employee;
}

export function deleteOfficeEmployee(state, employeeId, now = new Date()) {
  const employee = state.officeEmployees.find((item) => item.id === employeeId || item.employeeId === employeeId);
  if (!employee) throw new Error("Office employee not found.");
  const requiredRecords = state.assignments.some((assignment) => assignment.officeEmployeeId === employee.id);
  if (requiredRecords) {
    employee.status = "Inactive";
    employee.deletedAt = isoDate(now);
    addActivity(state, "Office employee removal prevented; record preserved", `${employee.firstName} ${employee.lastName} (${employee.id})`, now);
    throw new Error("Employee records are required for training history and were preserved; employee was deactivated.");
  }
  state.officeEmployees = state.officeEmployees.filter((item) => item !== employee);
  addActivity(state, "Office employee deleted", `${employee.firstName} ${employee.lastName} (${employee.id})`, now);
  return employee;
}

export function deleteDriver(state, driverId, now = new Date()) {
  const driver = state.drivers.find((item) => item.id === driverId);
  if (!driver) throw new Error("Driver not found.");
  const assignmentIds = new Set(state.assignments
    .filter((assignment) => assignment.driverId === driverId)
    .map((assignment) => assignment.id));
  state.drivers = state.drivers.filter((item) => item.id !== driverId);
  state.assignments = state.assignments.filter((assignment) => assignment.driverId !== driverId);
  state.attempts = state.attempts.filter((attempt) => !assignmentIds.has(attempt.assignmentId));
  addActivity(state, "Driver deleted", `${driver.name} (${driver.id})`, now);
  return driver;
}

export function deleteCourse(state, courseId, now = new Date()) {
  const course = state.courses.find((item) => item.id === courseId);
  if (!course) throw new Error("Course not found.");
  const assignmentIds = new Set(state.assignments
    .filter((assignment) => assignment.courseId === courseId)
    .map((assignment) => assignment.id));
  state.courses = state.courses.filter((item) => item.id !== courseId);
  state.assignments = state.assignments.filter((assignment) => assignment.courseId !== courseId);
  state.attempts = state.attempts.filter((attempt) => !assignmentIds.has(attempt.assignmentId));
  addActivity(state, "Course deleted", course.title, now);
  return {
    course,
    fileIds: course.content.filter((item) => item.fileId).map((item) => item.fileId)
  };
}

export function deleteAssignment(state, assignmentId, now = new Date()) {
  const assignment = state.assignments.find((item) => item.id === assignmentId);
  if (!assignment) throw new Error("Assignment not found.");
  state.assignments = state.assignments.filter((item) => item.id !== assignmentId);
  state.attempts = state.attempts.filter((attempt) => attempt.assignmentId !== assignmentId);
  addActivity(state, "Assigned training deleted", assignmentId, now);
  return assignment;
}

export function assignmentStatus(assignment, now = new Date()) {
  if (assignment.status === "Completed") return "Completed";
  if (assignment.status === "Failed") return "Failed";
  if (assignment.expirationDate && assignment.expirationDate < isoDate(now)) return "Expired";
  return assignment.dueDate < isoDate(now) ? "Overdue" : "Open";
}

export function courseProgress(state, assignment) {
  const course = state.courses.find((item) => item.id === assignment.courseId);
  if (!course) return 0;
  if (assignment.status === "Completed") return 100;
  const required = course.content.filter((item) => item.required);
  if (!required.length) return 99;
  const total = required.reduce((sum, item) => sum + (assignment.progress?.content?.[item.id]?.percent || 0), 0);
  return Math.min(99, Math.round(total / required.length));
}

export function filterReportAssignments(state, filters = {}) {
  return state.assignments.filter((assignment) =>
    (!filters.driverId || filters.driverId === "all" || assignment.driverId === filters.driverId) &&
    (!filters.courseId || filters.courseId === "all" || assignment.courseId === filters.courseId) &&
    (!filters.status || filters.status === "all" || assignmentStatus(assignment) === filters.status)
  );
}

export function officeEmployeeDashboard(state, employeeId = null, now = new Date()) {
  const assignments = state.assignments.filter((assignment) =>
    assignment.officeEmployeeId && (!employeeId || assignment.officeEmployeeId === employeeId));
  const completed = assignments.filter((assignment) => assignment.status === "Completed").length;
  const overdue = assignments.filter((assignment) => assignmentStatus(assignment, now) === "Overdue").length;
  const attempts = state.attempts.filter((attempt) =>
    assignments.some((assignment) => assignment.id === attempt.assignmentId));
  return {
    completionRate: assignments.length ? Math.round(completed / assignments.length * 100) : 0,
    completed,
    pending: assignments.length - completed,
    overdue,
    assessmentResults: attempts.map((attempt) => ({
      score: attempt.score,
      passed: attempt.passed,
      attemptedAt: attempt.attemptedAt
    }))
  };
}

export function exportCsv(state, filters = {}) {
  const rows = [["Driver Name", "Driver ID", "Course Name", "Training Status", "Completion Date", "Test Score", "Assessment Result"]];
  for (const assignment of filterReportAssignments(state, filters)) {
    const driver = state.drivers.find((item) => item.id === assignment.driverId);
    const course = state.courses.find((item) => item.id === assignment.courseId);
    const attempts = state.attempts.filter((item) => item.assignmentId === assignment.id);
    const latest = attempts.reduce((current, attempt) => (
      !current || attempt.attemptedAt > current.attemptedAt ? attempt : current
    ), null);
    const result = latest?.passed === true || (!latest && assignment.status === "Completed")
      ? "Passed"
      : latest?.passed === false || assignment.status === "Failed"
        ? "Failed"
        : "Not taken";
    rows.push([
      driver?.name || "",
      assignment.driverId,
      course?.title || "",
      assignmentStatus(assignment),
      assignment.completedAt || "",
      latest?.score ?? assignment.score ?? "",
      result
    ]);
  }
  return `\uFEFF${rows.map((row) => row.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(",")).join("\r\n")}`;
}
