import assert from "node:assert/strict";
import test from "node:test";
import {
  STORAGE_KEY,
  assignmentStatus,
  courseProgress,
  createAssignment,
  createCourse,
  createBulkAssignments,
  createDriver,
  createOfficeEmployee,
  createOfficeEmployeeAssignment,
  createBulkOfficeAssignments,
  createInitialState,
  deleteAssignment,
  deleteCourse,
  deleteDriver,
  exportCsv,
  loadState,
  requiredContentComplete,
  saveState,
  scoreAnswers,
  submitAttempt,
  updateCourse,
  updateContentProgress,
  updateDriver,
  updateOfficeEmployee,
  deactivateOfficeEmployee,
  reactivateOfficeEmployee,
  deleteOfficeEmployee,
  officeEmployeeDashboard,
  normalizePhone,
  formatPhone,
  normalizeHireDate,
  formatHireDate,
  summarizePersonnel
} from "../assets/model.js";

const now = new Date("2026-01-15T12:00:00Z");

test("initial state includes the documented synthetic records", () => {
  const state = createInitialState(now);
  assert.equal(state.drivers.length, 4);
  assert.equal(state.courses.length, 6);
  assert.equal(state.assignments.length, 8);
  assert.equal(state.assignments[0].dueDate, "2026-01-13");
  assert.ok(state.notificationTemplates.length >= 4);
  assert.ok(state.notificationOutbox.length === 0);
});

test("duplicate open assignments are rejected", () => {
  const state = createInitialState(now);
  assert.throws(
    () => createAssignment(state, { driverId: "DRV-101", courseId: "COURSE-001", dueDate: "2026-02-01" }),
    /already has an open assignment/
  );
});

test("assignment creation rejects unknown records", () => {
  const state = createInitialState(now);
  assert.throws(
    () => createAssignment(state, { driverId: "UNKNOWN", courseId: "COURSE-001", dueDate: "2026-02-01" }),
    /valid demo driver/
  );
});

test("quiz scoring respects the course threshold", () => {
  const course = createInitialState(now).courses[0];
  assert.deepEqual(scoreAnswers(course, [1, 0]), { score: 100, passed: true });
  assert.deepEqual(scoreAnswers(course, [0, 0]), { score: 50, passed: false });
});

test("a passing attempt completes and acknowledges an assignment", () => {
  const state = createInitialState(now);
  const assignment = state.assignments[0];
  updateContentProgress(state, assignment.id, "CONTENT-001", 100, now);
  const result = submitAttempt(state, assignment.id, [1, 0], true, now);
  assert.equal(result.attempt.passed, true);
  assert.equal(assignment.status, "Completed");
  assert.equal(courseProgress(state, assignment), 100);
  assert.equal(assignment.score, 100);
  assert.equal(assignment.acknowledgedAt, "2026-01-15");
});

test("a failing attempt leaves the assignment open", () => {
  const state = createInitialState(now);
  const assignment = state.assignments[0];
  updateContentProgress(state, assignment.id, "CONTENT-001", 100, now);
  const result = submitAttempt(state, assignment.id, [0, 1], true, now);
  assert.equal(result.attempt.passed, false);
  assert.equal(assignment.status, "Open");
});

test("course and driver creation validate required values", () => {
  const state = createInitialState(now);
  assert.throws(() => createDriver(state, { name: "Test Driver", id: "DRV-101" }), /already exists/);
  assert.throws(() => createCourse(state, {
    title: "",
    category: "General",
    duration: 10,
    description: "Description",
    lesson: "",
    content: [{ id: "CONTENT-T", title: "Lesson", type: "text", required: true }],
    questions: [{ prompt: "Question?", options: ["A", "B", "C", "D"], answer: 0 }],
    passThreshold: 80,
    maxAttempts: 3,
    acknowledgment: false
  }), /course title/);
});

test("driver IDs are entered and validated", () => {
  const state = createInitialState(now);
  const driver = createDriver(state, { name: "Fictitious Driver", id: "DRV-999" }, now);
  assert.equal(driver.id, "DRV-999");
  assert.equal(state.drivers.at(-1), driver);
  assert.throws(() => createDriver(state, { name: "Duplicate Driver", id: "DRV-999" }), /already exists/);
});

test("driver contact fields validate and edits preserve the permanent ID", () => {
  const state = createInitialState(now);
  assert.throws(() => createDriver(state, {
    name: "Invalid Email",
    id: "DRV-900",
    email: "not-an-email",
    phone: "5555550100"
  }), /valid email/);
  assert.throws(() => createDriver(state, {
    name: "Invalid Phone",
    id: "DRV-901",
    email: "driver@example.com",
    phone: "abc"
  }), /exactly 10 digits/);

  const driver = createDriver(state, {
    name: "Contact Driver",
    id: "DRV-902",
    truckNumber: "00124",
    email: "contact@example.com",
    phone: "(555) 555-0100"
  }, now);
  assert.equal(driver.truckNumber, "00124");
  assert.equal(typeof driver.truckNumber, "string");

  updateDriver(state, "DRV-902", {
    name: "Updated Driver",
    truckNumber: "00400",
    email: "updated@example.com",
    phone: "5555550101",
    status: "Inactive"
  }, now);
  assert.equal(driver.id, "DRV-902");
  assert.equal(driver.name, "Updated Driver");
  assert.equal(driver.truckNumber, "00400");
  assert.equal(driver.status, "Inactive");
});

test("bulk assignments create unique active records and skip duplicates", () => {
  const state = createInitialState(now);
  state.drivers.find((driver) => driver.id === "DRV-427").status = "Inactive";
  const result = createBulkAssignments(state, {
    driverIds: ["DRV-101", "DRV-101", "DRV-427"],
    courseIds: ["COURSE-001", "COURSE-003"],
    dueDate: "2026-03-01"
  }, now);
  assert.equal(result.summary.successful, 1);
  assert.equal(result.summary.skipped, 2);
  assert.equal(result.summary.failed, 0);
  assert.equal(state.assignments.filter((assignment) => assignment.driverId === "DRV-101" && assignment.courseId === "COURSE-003").length, 1);
});

test("deleting a driver cascades its assignments and attempts", () => {
  const state = createInitialState(now);
  deleteDriver(state, "DRV-204", now);
  assert.equal(state.drivers.some((driver) => driver.id === "DRV-204"), false);
  assert.equal(state.assignments.some((assignment) => assignment.driverId === "DRV-204"), false);
  assert.equal(state.attempts.some((attempt) => attempt.assignmentId === "ASN-004"), false);
});

test("deleting a course cascades assignments and returns uploaded file IDs", () => {
  const state = createInitialState(now);
  state.courses[0].content[0].fileId = "FILE-001";
  const deleted = deleteCourse(state, "COURSE-001", now);
  assert.equal(deleted.fileIds[0], "FILE-001");
  assert.equal(state.courses.some((course) => course.id === "COURSE-001"), false);
  assert.equal(state.assignments.some((assignment) => assignment.courseId === "COURSE-001"), false);
});

test("deleting an assignment removes its attempt history", () => {
  const state = createInitialState(now);
  deleteAssignment(state, "ASN-004", now);
  assert.equal(state.assignments.some((assignment) => assignment.id === "ASN-004"), false);
  assert.equal(state.attempts.some((attempt) => attempt.assignmentId === "ASN-004"), false);
});

test("course creation accepts mixed content and assessment settings", () => {
  const state = createInitialState(now);
  const course = createCourse(state, {
    title: "Test course",
    category: "General",
    duration: 10,
    description: "Description",
    lesson: "Lesson",
    content: [
      { id: "CONTENT-PDF", title: "Guide.pdf", type: "pdf", required: true },
      { id: "CONTENT-MP4", title: "Narration.mp4", type: "video", required: true }
    ],
    questions: [{ prompt: "Question?", options: ["A", "B", "C", "D"], answer: 0 }],
    passThreshold: 80,
    maxAttempts: 2,
    acknowledgment: false
  }, now);
  assert.equal(course.content.length, 2);
  assert.equal(course.maxAttempts, 2);
});

test("course edits append ordered training and gate existing assignments until required items are complete", () => {
  const state = createInitialState(now);
  const course = state.courses[0];
  const assignment = state.assignments[0];
  updateContentProgress(state, assignment.id, "CONTENT-001", 100, now);
  const addedContent = [
    { id: "CONTENT-PDF", title: "Guide.pdf", type: "pdf", required: true, fileId: "FILE-PDF", fileName: "Guide.pdf" },
    { id: "CONTENT-VIDEO", title: "Safety.mp4", type: "video", required: false, fileId: "FILE-VIDEO", fileName: "Safety.mp4" }
  ];

  const { course: updated, removedFileIds } = updateCourse(state, course.id, {
    ...course,
    content: [...course.content, ...addedContent]
  }, now);

  assert.deepEqual(removedFileIds, []);
  assert.deepEqual(updated.content.map((item) => item.id), ["CONTENT-001", "CONTENT-PDF", "CONTENT-VIDEO"]);
  assert.equal(requiredContentComplete(state, assignment), false);
  assert.throws(() => submitAttempt(state, assignment.id, [1, 0], true, now), /required training content/);
  updateContentProgress(state, assignment.id, "CONTENT-PDF", 100, now);
  assert.equal(requiredContentComplete(state, assignment), true);

  const result = updateCourse(state, course.id, {
    ...updated,
    content: [updated.content[0], updated.content[2]]
  }, now);
  assert.deepEqual(result.removedFileIds, ["FILE-PDF"]);
  assert.deepEqual(result.course.content.map((item) => item.id), ["CONTENT-001", "CONTENT-VIDEO"]);
});

test("state persists and invalid stored state falls back safely", () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value)
  };
  const state = createInitialState(now);
  saveState(storage, state);
  assert.deepEqual(loadState(storage), state);
  values.set(STORAGE_KEY, "{bad json");
  assert.equal(loadState(storage).version, 2);
});

test("phone and hire-date helpers normalize storage and format display", () => {
  assert.equal(normalizePhone("(555) 555-0100"), "5555550100");
  assert.equal(formatPhone("5555550100"), "(555) 555-0100");
  assert.equal(normalizeHireDate("12/31/2026"), "2026-12-31");
  assert.equal(formatHireDate("2026-12-31"), "12/31/2026");
  assert.equal(normalizeHireDate("02/30/2026"), "");
  assert.equal(normalizeHireDate("2026-02-30"), "");
});

test("office employees support CRUD, departments, assignments, and preserved removal", () => {
  const state = createInitialState(now);
  const employee = createOfficeEmployee(state, {
    employeeId: "EMP-900",
    firstName: "Alex",
    lastName: "Morgan",
    email: "alex@example.com",
    phone: "5555550100",
    jobTitle: "Analyst",
    department: "Operations",
    hireDate: "2026-01-10"
  }, now);
  assert.equal(employee.status, "Active");
  updateOfficeEmployee(state, employee.id, { ...employee, status: "Inactive" }, now);
  assert.equal(employee.status, "Inactive");
  reactivateOfficeEmployee(state, employee.id, now);
  assert.equal(employee.status, "Active");

  state.courses[0].audience = "Both";
  const assignment = createOfficeEmployeeAssignment(state, {
    officeEmployeeId: employee.id,
    courseId: state.courses[0].id,
    dueDate: "2026-02-01"
  }, now);
  assert.equal(assignment.officeEmployeeId, employee.id);
  assert.equal(officeEmployeeDashboard(state, employee.id, now).pending, 1);

  assert.throws(() => deleteOfficeEmployee(state, employee.id, now), /preserved/);
  assert.equal(state.officeEmployees.some((item) => item.id === employee.id), true);
  assert.equal(employee.status, "Inactive");

  const bulk = createBulkOfficeAssignments(state, {
    department: "Operations",
    courseIds: [state.courses[1].id],
    dueDate: "2026-03-01"
  }, now);
  assert.ok(bulk.summary.skipped >= 0);
});

test("course audience can target drivers, office employees, or both", () => {
  const state = createInitialState(now);
  const officeCourse = createCourse(state, {
    title: "Office Safety",
    category: "Safety",
    duration: 10,
    description: "Office safety course",
    lesson: "Follow workplace safety procedures.",
    audience: "Office Employees",
    content: [{ id: "OFFICE-CONTENT", title: "Lesson", type: "text", required: true }],
    questions: [{ prompt: "Question?", options: ["A", "B"], answer: 0 }],
    passThreshold: 80,
    maxAttempts: 3,
    acknowledgment: false
  }, now);
  assert.equal(officeCourse.audience, "Office Employees");
  const employeeAssignment = createOfficeEmployeeAssignment(state, {
    officeEmployeeId: "EMP-101",
    courseId: officeCourse.id,
    dueDate: "2026-03-01"
  }, now);
  assert.equal(employeeAssignment.officeEmployeeId, "EMP-101");
});

test("assessment is blocked until required content is complete", () => {
  const state = createInitialState(now);
  const assignment = state.assignments[0];
  assert.equal(requiredContentComplete(state, assignment), false);
  assert.throws(() => submitAttempt(state, assignment.id, [1, 0], true, now), /required training content/);
  updateContentProgress(state, assignment.id, "CONTENT-001", 100, now);
  assert.equal(requiredContentComplete(state, assignment), true);
});

test("course progress reaches 100 only after passing the assessment", () => {
  const state = createInitialState(now);
  const assignment = state.assignments[0];
  updateContentProgress(state, assignment.id, "CONTENT-001", 100, now);
  assert.equal(courseProgress(state, assignment), 99);
  assert.equal(assignment.status, "Open");

  submitAttempt(state, assignment.id, [1, 0], true, now);
  assert.equal(assignment.status, "Completed");
  assert.equal(courseProgress(state, assignment), 100);
});

test("maximum attempts automatically assign remedial training", () => {
  const state = createInitialState(now);
  const assignment = state.assignments[0];
  updateContentProgress(state, assignment.id, "CONTENT-001", 100, now);
  submitAttempt(state, assignment.id, [0, 1], true, now);
  submitAttempt(state, assignment.id, [0, 1], true, now);
  submitAttempt(state, assignment.id, [0, 1], true, now);
  assert.equal(assignment.status, "Failed");
  const remedial = state.assignments.find((item) => item.remedialReason && item.driverId === assignment.driverId);
  assert.ok(remedial);
  assert.equal(remedial.status, "Open");
});

test("passing recurring training schedules the next assignment", () => {
  const state = createInitialState(now);
  const assignment = createAssignment(state, {
    driverId: "DRV-318",
    courseId: "COURSE-001",
    dueDate: "2026-02-01",
    expirationDate: "2027-02-01",
    recurrence: "annually"
  }, now);
  updateContentProgress(state, assignment.id, "CONTENT-001", 100, now);
  submitAttempt(state, assignment.id, [1, 0], true, now);
  const recurring = state.assignments.find((item) => item.id !== assignment.id && item.recurrence === "annually");
  assert.equal(recurring.dueDate, "2027-02-01");
});

test("CSV includes Excel-compatible headers, records, and escaped values", () => {
  const state = createInitialState(now);
  state.drivers[0].name = 'Avery, "Demo"';
  const csv = exportCsv(state);
  assert.match(csv, /^\uFEFF"Driver Name","Driver ID","Course Name","Training Status","Completion Date","Test Score","Assessment Result"/);
  assert.match(csv, /"Avery, ""Demo"""/);
  assert.match(csv, /"Jordan Lee","DRV-204","Cargo Securement","Completed","2026-01-15","100","Passed"/);
  assert.ok(csv.includes("\r\n"));
  assert.equal(csv.split("\r\n").length, state.assignments.length + 1);
});

test("CSV export applies report filters and emits only a header when no records match", () => {
  const state = createInitialState(now);
  const csv = exportCsv(state, {
    driverId: "DRV-101",
    courseId: "COURSE-001",
    status: "Overdue"
  });
  assert.equal(csv.split("\r\n").length, 2);
  assert.match(csv, /"Avery Morgan","DRV-101","Hours of Service Essentials","Overdue"/);
  assert.doesNotMatch(csv, /Jordan Lee|Cargo Securement/);

  const emptyCsv = exportCsv(state, {
    driverId: "DRV-101",
    courseId: "COURSE-003"
  });
  assert.equal(emptyCsv.split("\r\n").length, 1);
});

test("assignment status distinguishes overdue records", () => {
  const state = createInitialState(now);
  assert.equal(assignmentStatus(state.assignments[0], now), "Overdue");
  assert.equal(assignmentStatus(state.assignments[1], now), "Open");
});

test("dashboard personnel counts match the directories: inactive, deleted, and duplicate records are excluded", () => {
  const state = createInitialState(now);
  // Seeded data: 4 drivers (1 inactive) and 3 office employees (1 inactive).
  assert.deepEqual(summarizePersonnel(state.drivers), { total: 4, active: 3, inactive: 1 });
  assert.deepEqual(summarizePersonnel(state.officeEmployees), { total: 3, active: 2, inactive: 1 });

  const records = [
    { id: "EMP-1", employeeId: "EMP-1", status: "Active" },
    { id: "dup", employeeId: "emp-1", status: "Active" }, // same person, different casing
    { id: "EMP-2", employeeId: "EMP-2", status: "Inactive" },
    { id: "EMP-3", employeeId: "EMP-3", status: "Active", deletedAt: "2026-01-01T00:00:00Z" },
    { id: "LEGACY-4", status: "Active" }, // older records fall back to id
    null
  ];
  assert.deepEqual(summarizePersonnel(records), { total: 3, active: 2, inactive: 1 });
  assert.deepEqual(summarizePersonnel([]), { total: 0, active: 0, inactive: 0 });
  assert.deepEqual(summarizePersonnel(undefined), { total: 0, active: 0, inactive: 0 });
});
