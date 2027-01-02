# Delgado Logistics LMS

A responsive fleet-safety training platform with an authenticated dashboard system, course library, mixed-media content, resumable progress, assignments, reports, certificates, and a managed Question Bank and Test Builder backend.

## Quick Start: Complete Application with Backend

### Prerequisites
- Node.js 22.13+ (Node.js 24 recommended)
- npm (included with Node.js)
- Docker and Docker Compose (for PostgreSQL)

### Setup & Run (Two Terminal Windows)

**Terminal 1 - Database:**
```sh
npm run db:up
```

**Terminal 2 - Backend & Frontend:**
```sh
npm install
npm run start:backend
```

`npm run start:backend` first stops any older Delgado LMS backend still bound to the port (it records its PID in
`data/.backend-<port>.pid`, and falls back to `lsof`/`ss` for processes started before that), then rebuilds the
frontend and starts the current server code. This guarantees the API routes the frontend was built against are
the ones being served; a stale process would otherwise answer with `API route not found`.

Then open your browser to: **`http://127.0.0.1:8000`**

The backend server runs on **port 8000** (backend API and frontend assets).

### Local Test Accounts

Three pre-configured accounts are available in development mode:

#### Administrator
- Email: `admin@delgado.local`
- Password: `local-only-change-me`
- Access: Full admin dashboard with user management, course creation, audit logs

#### Driver
- Email: `driver@delgado.local`
- Password: `local-only-change-me`
- Access: Driver training dashboard with assigned courses

#### Office Employee
- Email: `office@delgado.local`
- Password: `local-only-change-me`
- Access: Office employee training dashboard with department-specific courses

The demo driver login is linked to the existing demo driver record **Avery Morgan (DRV-101)** and the demo
office login to the first existing office employee record (a sample record is created only when none exists);
existing personnel records and assignments are reused, never duplicated (`LOCAL_DRIVER_ID`, `LOCAL_DRIVER_NAME`,
`LOCAL_OFFICE_EMPLOYEE_ID` in `.env`). Demo accounts may also sign in with their employee ID as the username.

#### Individual employee logins (development and testing only)
Every existing driver and office employee record can receive its own login from **Account management →
Generate employee logins** (administrators only; available only when `AUTH_MODE=local` and
`NODE_ENV` is not `production`):

- the **employee ID is the username** (sign in with it or with the account email);
- each account gets a **unique random temporary password** that is shown to the administrator once, stored in
  PostgreSQL only as a scrypt hash, and must be replaced at the first sign-in (the API refuses everything except
  the password change until then);
- accounts are linked to their personnel record and role automatically; records that already have a login are
  reused, inactive personnel receive a suspended login;
- **Issue temporary password** on any account resets it to a new one-time temporary password (old password and
  sessions are invalidated, change forced at next sign-in). Everything is written to the audit log.

No credentials are stored in the repository: the only fixed demo passwords are the local-development defaults above.

---

## Application Features

### Developer Operations Center

The existing **Developer tools** page includes a read-only operations center. Access uses the same
server-enforced Developer and Cognito MFA checks as the other developer tools; each successful
diagnostic read is recorded in the existing append-only audit log. System settings and the existing
developer diagnostics remain available.

- The error console records HTTP 5xx responses and failures of the instrumented background jobs.
  Each entry contains only a generated correlation ID, timestamp, fixed component/classification,
  and severity. It does not collect exception text, URLs, request bodies, account identifiers, or
  personnel information. The API returns the same ID in `X-Correlation-ID`. Frequency is the count
  of matching classifications and components in the last 30 days.
- The email monitor shows the last 30 days of the existing outbox, without recipients, message
  contents, provider errors, or message IDs. **Submitted to SES** means SES accepted the send,
  not that the recipient received it; **Simulated** messages are labeled separately. The application
  does not currently ingest verified SES delivery, bounce, or complaint events, even when an SES
  configuration set is configured; those outcomes are unavailable, not inferred.
- The job monitor shows the reminder worker and telemetry-retention task. Next-run timestamps are
  estimates based on a running process, not durable scheduler guarantees; a stopped or stale worker
  is shown as unknown. Reminder failures are visible in email activity; automatic job retry counts
  are not available. Multiple backend instances each run their own timers.
- New error and job records are retained for 30 days and pruned at startup and daily thereafter while
  the backend runs. The monitor only displays the last 30 days of existing email history; it does not
  delete the outbox or change its existing retention. Telemetry collection is best effort: database
  failures are logged to the server console and may leave gaps in the console.

**Migration:** normal backend startup applies the idempotent `server/schema.sql` changes, creating
`operation_errors`, `operation_job_runs`, and their indexes. The database role therefore needs the
same schema-change permissions required by existing startup migrations. No new service, environment
variable, or paid dependency is required. Existing records are not backfilled, and the operations
center cannot report historical errors or job runs from before this change.

### Authenticated Portals

#### Admin Dashboard
- **Active Users**: Counted from the same Drivers and Office Employees records the management pages list (one person per employee ID; deleted/retired records and inactive personnel excluded; administrator login accounts are not personnel and are never counted). The card notes how many inactive records were left out, and refreshes automatically when personnel records are added, edited, deactivated, or deleted.
- **Recent Activity**: Audit events shown in an aligned timestamp / activity / people grid; event codes such as `user_logout` read as "User logged out" and people are shown by name or email instead of IDs (the original record reference stays available on each card).
- **User Management**: Create accounts, assign roles, manage MFA, deactivate/reactivate users
- **Course Management**: Create, edit, and manage training courses
- **Assignments**: Assign courses to drivers and office employees
- **Reports**: View training completion, compliance, and audit reports
- **Question Bank**: Build and organize multiple-choice questions and tests
- **Audit Log**: Track all system actions and changes

#### Driver Portal
- **Personalized dashboard** built only from the signed-in driver's own training records: a greeting with the driver's name, an overall **completion ring** (courses completed ÷ courses assigned), and statistic cards for Assigned Courses, Due This Week, In Progress, and Certificates. Nothing is shown that is not in the database (no sample statistics).
- **Assigned / overdue / due soon / in progress / not started / completed** filter chips over the course cards; each card shows the category, a text + glyph status badge, due date wording ("Due in 3 days", "Overdue by 2 days"), the **estimated duration** when the course has one configured, materials reviewed, assessment settings, attempts remaining, a per-course progress ring and bar, and the latest score.
- **Resume Course**: the exact place the driver left off (PDF page, slide, or video timestamp) is saved with the progress record. A "Continue where you left off" card and the course card's **Resume Course** button return to that saved position; the course viewer announces where it resumed. **Start Course / Continue Course / Review Course** are still chosen from the saved training record.
- **Training history**: completed and closed assignments with completion date, score, attempt count, and Certificate / Review actions.
- **Reminders** derived from due dates: overdue and due-within-7-days assignments with a direct open/resume link.
- Responsive course viewer for uploaded PowerPoint presentations, PDFs, images, videos, documents, and lesson text, with a "Course outline · N of M steps complete" header
- Take the course assessment (generated server-side from the course's own question bank) once required materials are complete
- **My certificates**: Print Certificate (dedicated `@page` print styles: US Letter, landscape, 0.5in margins, exactly one page per certificate, navigation/buttons/footer hidden) and Download PDF (generated in the browser with pdf-lib on the same 8.5×11in landscape page, with the Delgado logo and certificate data)
- **My achievements** (Phase 2 gamification): achievement badges, completion milestones, personal learning goals, and monthly learning / safety challenges — see [Learner achievements](#learner-achievements-drivers-and-office-employees) below
- Navigation: **My training · My tests · My certificates · My achievements** (identical geometry on the desktop sidebar and the compact dropdown); on phones a fixed **bottom tab bar** with the same four destinations sits within thumb reach (participants only; the administrator workspace keeps the dropdown)
- **Accessible, colour-blind-safe status**: every status is a text label plus a shape glyph (✓ Completed, ◐ In progress, ○ Not started, ! Overdue, ✕ Failed, ⏱ Expired) on a palette chosen to stay distinct under deuteranopia, protanopia, and tritanopia; rings and progress bars repeat the percentage as text

#### Office Employee Portal
- Same learner experience as drivers (dashboard, course cards, Resume Course, history, viewer, assessments, certificates, achievements)
- Employee ID and department shown from the office employee record

#### Learner achievements (drivers and office employees)
- **Derived only from verified training records.** Every badge, milestone, goal, and challenge is evaluated by the server from the learner's own `training_assignments` (status `Completed` with a recorded completion date) and graded `test_attempts`. Nothing is awarded for speed: there is no "fastest completion", no time-on-page, and no way to earn anything without passing the course assessment. No sample learners, badges, or records are seeded.
- **Badge catalogue** (`server/achievements.js`, reviewed in code): completion milestones (1 / 5 / 10 / 25 courses, *Fully Current*), consistency (*On-Time Finisher*, *Deadline Dependable*, courses completed in 3 / 6 different months), assessment quality (*Prepared and Passed* for first-attempt passes, *High Marks* ≥ 90%, *Perfect Score*), safety & compliance (*Safety Focused*; drivers: *Road Safety Champion*; office employees: *Compliance Ready*), and challenge badges. Badges limited to one role are only ever shown to that role.
- **My achievements page**: earned badges with the date the criteria were met, locked badges with their earning criteria and numeric progress, an "Up next" strip with the closest achievements, the milestone track, this month's challenges, and personal goals. Filter chips (All / Earned / Locked) only show or hide cards.
- **Dashboard strip**: badge count and progress toward the next available achievement on the learner's training portal, plus a brief celebration card for awards not yet acknowledged ("Got it").
- **Celebrations** are brief and professional: a card listing what was earned appears with the assessment result and on the portal until acknowledged. No confetti or looping motion; the single fade-in is disabled under `prefers-reduced-motion`.
- **Personal learning goals**: "Complete N courses" (optionally in one category) or "Complete everything currently assigned to me" (snapshots the open assignments), with an optional target date; up to three active goals. Only completions recorded *after* a goal is set count toward it.
- **Monthly learning and safety challenges**: administrators and the Developer schedule challenges from **Monthly challenges** (title, learning / safety, audience Drivers / Office Employees / Both, criteria, target, month or date range, description) with role-appropriate presets. Criteria: complete courses, complete courses on or before the due date, pass on the first attempt, complete courses in a category, pass with a minimum score. Completion is evaluated from completions inside the period only; a challenge for another audience is never shown or awarded.
- **Automatic evaluation** runs when a course assessment is passed (the response includes `achievements`) and as a catch-up on the learner's own visit to the portal, so historical completions earn their badges with the original completion date as `earned_at`. Awards are persisted once per learner (`UNIQUE (user_id, achievement_key)`, `UNIQUE (challenge_id, user_id)`, inserted with `ON CONFLICT DO NOTHING`), so re-evaluation can never duplicate a badge. Awards are audited (`Achievement earned`, `Challenge completed`, `Learning goal created/archived`, `Learning challenge created/updated`).
- **Accessible and colour-blind safe**: earned / locked / new are text labels with glyphs (✓ / 🔒) and each badge category has its own emblem shape (circle, diamond, rounded square, shield, hexagon); progress bars repeat the numbers as text and carry `role="progressbar"`. Responsive single-column layout on phones.
- **View as learner** (Developer preview) shows the learner's achievements exactly as they see them, read-only: the preview never evaluates, awards, acknowledges, or changes goals (`/api/my/achievements` returns `readOnly: true`; every write is refused with `403 { previewReadOnly: true }`).

#### Course delivery (drivers and office employees)
- **Assigned courses only**: the portal lists the training assignments that belong to the signed-in employee; the backend (`/api/my/*`) resolves every request through the employee's own driver / office employee record, so another person's assignments, progress, attempts, or course files cannot be read or changed (unknown or foreign assignment ids return 404, content files for unassigned courses return 403, administrators are not participants).
- **Progress saved to PostgreSQL**: each material is tracked in `course_progress` (per assignment and content item; progress never moves backwards). PDFs and PowerPoint decks complete when the last page/slide is reached, videos at 95% watched (seeking ahead is blocked), images once displayed, other documents and lesson text with a "Mark as reviewed/complete" button. The assignment's `progress_percent` counts every material plus the assessment as equal steps.
- **Saved position (Resume Course)**: alongside the percentage, `course_progress.position` stores where the participant is inside the material (`{ page, pageCount }` for PDFs, `{ slide, slideCount }` for presentations, `{ seconds, duration }` for video). The position follows the furthest point reached, so re-reading an earlier page never moves it backwards. `/api/my/courses` returns `resume` (the most recently saved, still-unfinished material and its position) for open assignments; the viewer opens there, and falls back to the first unfinished material when nothing is saved.
- **Assigned only**: the **My tests** page lists only assessments attached to the employee's own training assignments ("No assessments have been assigned to you." otherwise). Publishing a course assessment makes it *assignable* from the Assignments page; it never appears for anyone until assigned. The API enforces the same rule (`POST /api/driver|office/tests/:testId/attempts` returns 403 for unassigned assessments and 409 while required training material is incomplete, and these denials are audited).
- **Assessment**: drawn from the course-specific question bank using the configured question count, random/fixed selection, question and answer shuffling, time limit, and attempt limit; graded on the server. Scores, pass/fail, attempt count, completion date, and best score are written to `training_assignments` (`Completed` when passed, `Failed` when the attempt limit is exhausted without a pass). Courses that require it gate the assessment behind the required materials and an acknowledgment checkbox.
- **Administrator views update automatically**: Assignments and Reports read the same server records (status, progress %, items completed, attempts, latest score, completion date, CSV export), the Course library shows completed assignments and graded attempts, and completions appear in the audit log and the dashboard completion rate.
- **Responsive**: the viewer stacks the outline above the content on tablets and phones, fits PDF pages to the viewport, and keeps touch targets at 44px.

#### Account Management (administrators)
- **Email invitations**: Invite drivers and office employees from the Add Driver / Add Office Employee forms (“Send account invitation” checkbox), from any existing personnel record, or in bulk from Account management
- **Self-service activation**: Recipients open a single-use activation link (expires after 24 hours by default), create and confirm their own password, and are taken straight to their role's portal. The email address is the sign-in username and the role is fixed server-side by the administrator
- **Account lifecycle**: Status, invitation date, activation date, and last login for every account, with Resend Invitation, Revoke Invitation, Reset Password, Suspend Account, and Reactivate Account actions
- **Editable email templates**: Invitation and password reset emails can be customized with dynamic placeholders
- **Development mailbox**: Until production email delivery is configured, account emails are recorded as “Simulated” in the notification outbox and shown (with their secure links) in Account management
- **Audit trail**: Every invitation, activation, suspension, reactivation, template change, and password reset is recorded in the append-only audit log
- **View as learner (Developer only)**: From Account management the Developer can select any existing driver or office employee account and open that learner's *actual* portal — assigned courses, saved progress and resume position, assessment history, scores, and certificates — in a read-only preview. The Developer stays signed in as themselves: no learner password is read or reset, no Cognito session is impersonated, and the Developer's session cookie is unchanged. The preview is a separate server-side record (`learner_preview_sessions`) referenced by its own HttpOnly cookie, expires automatically (`LEARNER_PREVIEW_MINUTES`, default 30), and is ended by **Exit Preview**, sign-out, or starting another preview. While it is active the server refuses every non-read request (`403`, `previewReadOnly: true`) so the preview can never change course progress, submit assessments, generate certificates, alter accounts, or trigger notifications, and learner-portal reads skip the side effects a learner's own visit would cause. A persistent banner names the previewed learner, states the session is read-only, counts down to expiry, and offers Exit Preview. Administrators and learners are refused by the server (`403`, audited). Audit events: `Learner preview started`, `Learner preview ended` (exit / expired / replaced / signed_out), `Learner preview write blocked`, `Learner preview denied`.

### Core Features
- **Branded Login Page**: Delgado Logistics branded authentication interface with a Forgot Password link
- **Secure Password Reset**: Email-based password recovery workflow using single-use, hashed reset links
- **Multi-Factor Authentication (MFA)**: TOTP-based 2FA enrollment and verification
- **Role-Based Dashboard Routing**: Automatic routing to appropriate dashboard based on user role
- **Course Builder**: Create courses with text, PDF, PowerPoint, and MP4 content
- **Assignments**: Configure due dates, expiration, attempt limits, and passing scores
- **Progress Tracking**: Resume courses from where you left off
- **Certificates**: Generate and print completion certificates
- **CSV Imports**: Import bulk employees and question banks via CSV

#### Course-Specific Question Banks & Assessments (administrators)
- In the authenticated application, **Create course** opens the full visual builder with an unpublished draft. Components and files save as they are added; course information and assessment settings save with **Save course**. Closing the builder retains the draft for later editing or archiving. An untitled draft cannot be published.
- The standalone static prototype has no Phase 3 backend and retains its separate browser-local course form; use the authenticated application for the visual builder.
- **One bank per course**: creating a course automatically provisions a dedicated question bank linked by course ID; the course editor has a **Manage question bank** button and the centralized Question bank page includes a course selector for switching between course banks
- **Assessment settings per course**: number of questions, minimum passing percentage, random selection (new draw per attempt) or a fixed administrator-defined order, question-order and answer-order shuffling, maximum attempts, optional time limit
- **Server-side generation and grading**: assessments draw only from the course's bank, never include duplicates or questions from other courses, cannot be published without enough active questions, and are saved per attempt so refreshing/resuming never regenerates them; correct answers are never sent before submission
- **History preserved**: editing or archiving questions never changes completed attempts; legacy banks and tests are migrated into courses non-destructively on startup

#### Single source of course data
- In authenticated mode the Dashboard statistics, Course library, assignments, and portals all read the server database. Courses that still exist only in a browser's prototype workspace (localStorage/IndexedDB) are detected on the Course library page, which offers a one-click, idempotent **Import browser courses to the server** (a JSON backup of the browser data downloads first). Original course, content, personnel, and assignment IDs, uploaded files, and completion records are preserved; nothing is deleted.
- Back up the development database any time with `npm run db:backup` (writes `backups/delgado_lms-<timestamp>.sql`).

### Preserved Features
- **Existing LMS Layout**: Original sidebar navigation, topbar, and styling
- **Course Library**: Existing course functionality retained
- **Question Bank**: Build reusable question collections by course and category
- **Test Builder**: Create tests with randomized questions and automatic grading
- **Reports**: Training completion reports and audit trails

---

## Running Tests

### All Tests (Syntax check + Unit + E2E)
```sh
npm test
```

### Unit Tests Only
```sh
npm run test:unit
```

### End-to-End (Playwright) Tests

The browser suite runs two Playwright projects:

| Project | Server | Specs |
| --- | --- | --- |
| `authenticated` | The real Node.js backend (`server/index.js`) started by `scripts/test-backend.js` on port 8100 against an isolated PostgreSQL database named `delgado_lms_test` | `authentication-flow`, `all-roles-login`, `backend`, `account-invitations`, `course-assessments`, `course-delivery`, `course-sync`, `dashboard`, `navigation-scroll` |
| `prototype` | The static `_site/` build served by `scripts/static-server.js` on port 8101 (GitHub Pages preview mode, no backend) | `lms` |

PostgreSQL must be running (`npm run db:up`). The launcher waits for PostgreSQL, creates `delgado_lms_test`
if it does not exist, and refuses to start unless the database name ends in `_test`, so your development
database (`delgado_lms`) is never used or modified by tests. Playwright verifies `GET /api/health` returns
`200` with `authMode: "local"` before any authenticated test runs. Set `TEST_DATABASE_URL` to point the
tests at a different PostgreSQL server.

```sh
npm run test:e2e            # everything
npm run test:e2e:auth       # authenticated project only (run this first when debugging sign-in)
npm run test:e2e:prototype  # static prototype only
```

---

## Development

### Browser-Local Prototype (Without Backend)

If you want to run just the prototype without authentication:

```sh
npm install
npm start
```

Then open: `http://127.0.0.1:8000`

This serves the `_site/` build with a small Node static server (`scripts/static-server.js`). There is no
`/api`, so the frontend runs in prototype mode with localStorage. The authenticated application always
requires signing in through the backend; prototype mode never bypasses backend authentication.

### Backend Development

For development with auto-reload:

```sh
npm run db:up  # Start PostgreSQL (Terminal 1)
npm run start:backend:watch  # Start backend with auto-reload (Terminal 2)
```

---

## Configuration

### Environment Variables

Copy `.env.example` to `.env`:

```sh
cp .env.example .env
```

Key settings:

```env
NODE_ENV=development
AUTH_MODE=local
DATABASE_URL=postgres://delgado:local-development-only@127.0.0.1:5432/delgado_lms

# Local demo accounts
LOCAL_ADMIN_EMAIL=admin@delgado.local
LOCAL_ADMIN_PASSWORD=local-only-change-me
LOCAL_DRIVER_EMAIL=driver@delgado.local
LOCAL_DRIVER_PASSWORD=local-only-change-me
LOCAL_DRIVER_ID=DRV-LOCAL
LOCAL_OFFICE_EMAIL=office@delgado.local
LOCAL_OFFICE_PASSWORD=local-only-change-me
LOCAL_OFFICE_EMPLOYEE_ID=OFFICE-LOCAL

SESSION_SECRET=local-only-session-signing-key-change-me

# Developer "View as learner" previews expire after this many minutes (1-120, default 30)
LEARNER_PREVIEW_MINUTES=30
```

### Production Configuration

For AWS Cognito deployment:

```env
NODE_ENV=production
AUTH_MODE=cognito
COGNITO_USER_POOL_ID=your-user-pool-id
COGNITO_CLIENT_ID=your-client-id
COGNITO_DOMAIN=https://your-domain.auth.us-east-1.amazoncognito.com
COGNITO_REDIRECT_URI=https://your-app.example.com/api/auth/cognito/callback
DATABASE_URL=postgres://user:password@your-db-host/delgado_lms
PG_SSL=true
S3_BUCKET=your-bucket-name
AWS_REGION=us-east-1
```

---

## API Endpoints

### Authentication
- `POST /api/auth/local` - Login with email (or employee-ID username) and password
- `POST /api/auth/logout` - Logout
- `POST /api/auth/forgot-password` - Request password reset
- `POST /api/auth/reset-password` - Reset password with token
- `POST /api/auth/change-password` - Change password while logged in
- `GET /api/session` - Get current session user

### Employee logins (Admin only; development/testing)
- `POST /api/admin/employee-accounts/provision` - Create logins for all personnel records without one (temporary passwords returned once)
- `POST /api/admin/accounts/:userId/temporary-password` - Issue a new one-time temporary password for an account

### User Management (Admin only)
- `GET /api/admin/users` - List all users
- `POST /api/admin/users` - Create new user
- `POST /api/users/:userId/mfa/setup` - Setup MFA
- `POST /api/users/:userId/mfa/verify` - Verify MFA code
- `POST /api/users/:userId/deactivate` - Deactivate user
- `POST /api/users/:userId/reactivate` - Reactivate user

### Drivers
- `GET /api/drivers` - List drivers
- `POST /api/drivers` - Create driver
- `PATCH /api/drivers/:driverId` - Update driver

### Office Employees
- `GET /api/office-employees` - List office employees
- `POST /api/office-employees` - Create office employee
- `PATCH /api/office-employees/:employeeId` - Update office employee
- `DELETE /api/office-employees/:employeeId` - Delete office employee

### Questions & Tests
- `GET /api/question-banks` - List question banks
- `POST /api/question-banks` - Create question bank
- `GET /api/questions` - List questions
- `POST /api/question-banks/:bankId/questions` - Add question
- `POST /api/question-banks/:bankId/import` - Import CSV questions
- `GET /api/tests` - List tests
- `POST /api/tests` - Create test
- `GET /api/tests/:testId/attempts` - List test attempts

### Course delivery (drivers and office employees; scoped to the signed-in employee)
- `GET /api/my/courses` - Assigned courses with status, progress, attempts, scores, and the Start/Continue/Review action
- `GET /api/my/courses/:assignmentId` - Course detail: materials with per-item progress, lesson text, assessment settings, attempt history
- `PUT /api/my/courses/:assignmentId/content/:contentId/progress` - Save progress (`{ "percent": 0-100, "position": { ... } }`) for one material; `position` is an optional flat object of non-negative numbers (e.g. `{ "page": 2, "pageCount": 5 }`)
- `POST /api/my/courses/:assignmentId/attempts` - Start or resume the course assessment (409 until required materials are complete)
- `POST /api/my/courses/:assignmentId/attempts/:attemptId/submit` - Submit answers (`{ "answers": { questionId: optionIndex }, "acknowledged": true }`); returns the graded result and the updated course record
- `GET /api/courses/:courseId/content/:contentId/file` - Course material file (administrators, or employees assigned to the course)

### Learner achievements (drivers and office employees; scoped to the signed-in employee)
- `GET /api/my/achievements` - Badges (earned / locked, criteria, dates, progress), milestone track, "up next", monthly challenges, and goals; the learner's own visit first awards anything their record qualifies for. During a Developer preview the previewed learner's view is returned read-only without evaluating or awarding
- `POST /api/my/achievements/acknowledge` - Mark newly earned badges and challenge completions as seen
- `POST /api/my/goals` - Create a personal goal (`{ "type": "complete_courses", "target": 3, "category": "Safety", "targetDate": "2026-03-31" }` or `{ "type": "clear_assigned" }`); at most three active goals
- `DELETE /api/my/goals/:goalId` - Archive one of your goals
- `POST /api/my/courses/:assignmentId/attempts/:attemptId/submit` - Now also returns `achievements: { earned, challengesCompleted, goalsAchieved }` for a passed attempt

### Monthly challenges (administrators and the Developer)
- `GET /api/learning-challenges` - All scheduled challenges with completion counts
- `POST /api/learning-challenges` - Schedule a challenge (`{ "title", "description", "type": "learning|safety", "audience": "Drivers|Office Employees|Both", "rule": "completed_courses|on_time_completions|first_attempt_passes|category_completions|high_scores", "target": 1-50, "config": { "category" | "minScore" }, "month": "YYYY-MM" }` or `periodStart` / `periodEnd`)
- `PATCH /api/learning-challenges/:challengeId` - Update any field or set `active: false`

### View as learner (Developer only)
- `POST /api/developer/learner-preview` - Start a read-only, time-limited preview of a driver or office employee account (`{ "userId": "…" }`); sets the `delgado_preview` cookie, returns `{ preview: { id, expiresAt, learner: {…} } }`. Administrators and learners receive 403 (audited)
- `POST /api/developer/learner-preview/exit` - End the active preview and clear its cookie
- `GET /api/session` - Includes `preview` (or `null`) so the banner survives reloads
- While a preview is active, `GET /api/my/courses`, `GET /api/my/courses/:assignmentId`, `GET /api/my/achievements` and `GET /api/driver|office/tests` return the previewed learner's records, and every non-read request is refused with `403 { previewReadOnly: true }`

### Audit & Monitoring
- `GET /api/health` - Health check
- `GET /api/audit-events` - List audit events (Admin only)

---

## Stopping the Application

### Stop Backend
Press `Ctrl+C` in the backend terminal

### Stop Database (Preserves Data)
```sh
npm run db:down
```

---

## Troubleshooting

### "Cannot connect to backend"
- Ensure `npm run db:up` has completed
- Ensure `npm run start:backend` is running in another terminal
- Check that PostgreSQL container is running: `docker ps`

### "Login fails"
- Use the development test accounts listed above
- Ensure `AUTH_MODE=local` in `.env`
- Check browser console for errors

### "Port 8000 is in use"
```sh
# Kill the process using port 8000
lsof -ti:8000 | xargs kill -9
```

### "Database connection refused"
```sh
# Restart the database
npm run db:down
sleep 2
npm run db:up
```

---

## Database Management

### Schema migrations
`server/schema.sql` is applied on every backend start (`initializeDatabase`) and is written to be re-runnable (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`), so an existing database is upgraded in place without data loss. The Phase 2 gamification tables (`learner_achievements`, `learning_challenges`, `learner_challenge_completions`, `learner_goals`) are additive: no existing table, column, or record is modified, and existing training records earn their badges on the learner's next visit.

### Reset Database (Erases All Data)
```sh
npm run db:down
npm run db:up
npm run start:backend  # Will reinitialize schema
```

### Backup Database
```sh
docker compose exec postgres pg_dump -U delgado delgado_lms > backup.sql
```

### Restore from Backup
```sh
docker compose exec -T postgres psql -U delgado delgado_lms < backup.sql
```

---

## Security Notes

- **Development Only**: Local authentication is for development only
- **Change Passwords**: Always change `LOCAL_*_PASSWORD` values before sharing environments
- **Session Secret**: Change `SESSION_SECRET` to a random value in production
- **HTTPS**: Always use HTTPS in production with Cognito
- **Cognito staff MFA**: Administrator and Developer sessions require Cognito access-token `amr` evidence of a native password and authenticator MFA. Missing, password-only, or federated evidence is denied. Managed login must issue accurate `amr` claims; classic hosted UI is not supported for privileged sessions.

### Cognito authenticator enrollment

Configure the user pool for **optional** MFA with software-token MFA enabled, use Cognito managed login (not classic hosted UI), and enable the `aws.cognito.signin.user.admin` OAuth scope for the app client. Set `COGNITO_MFA_ENROLLMENT_ENABLED=true`, configure Cognito provisioning credentials with `AdminGetUser` permission, and enable SES with a verified sender and an HTTPS `PUBLIC_LMS_URL`. Enrollment invitations are available only for active, linked office employees; they contain a sign-in link and instructions, not credentials or authenticator data.

Employees sign in, open **Security Settings**, and choose **Set Up MFA**. They scan the locally generated QR code and enter a six-digit code. After confirmation they sign out and sign in again with their authenticator. The Developer can resend the invitation and see Cognito's current enrollment status in Account Management; enrollment never grants access. Granting Administrator access remains a separate Developer action, verified against Cognito, and invalidates earlier sessions. Ordinary learner accounts do not require MFA.

Test managed-login tokens and the full sign-in flow in the target user pool before rollout. Cognito classic hosted UI and federated sign-ins cannot satisfy this application's native password-plus-TOTP requirement. Do not rely on the legacy `MFA_REQUIRED_FOR_ADMINS` setting to enforce Cognito MFA.

**Rollout warning:** The staff-session check applies in Cognito mode even when self-service enrollment is disabled. Staff without verified password-plus-TOTP `amr` claims are blocked from staff tools; confirm managed-login and app-client configuration and test a Developer sign-in before deployment. See [Cognito authentication levels and methods](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-step-up-authentication.html). This application does not change the user pool's MFA configuration.

---

## Existing Integration Boundaries

The LMS does not yet provide:
- Legacy `.ppt` conversion
- Cross-device course synchronization
- Permanent course-file retention
- Malware scanning
- Production certificate signatures
- McLeod and Samsara fleet integrations
- Email notifications (SES not configured)

---

## GitHub Pages Static Deployment

The prototype continues to build and publish to GitHub Pages:

```sh
npm run build
```

Outputs optimized static files to `_site/` directory, deployable to GitHub Pages or any static host.

---

## Support & Contributing

For issues, feature requests, or contributions, please refer to the project's issue tracker and contribution guidelines.

---

## License

Delgado Logistics LMS - Prototype & Development


