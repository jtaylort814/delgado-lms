# Delgado Logistics LMS

A responsive fleet-safety training platform with an authenticated dashboard system, course library, mixed-media content, resumable progress, assignments, reports, certificates, and a managed Question Bank and Test Builder backend.

## Quick Start: Complete Application with Backend

### Prerequisites
- Node.js 20+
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

---

## Application Features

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
- View assigned courses
- Track training progress
- Complete courses and assessments
- Download completion certificates
- View upcoming due dates and notifications

#### Office Employee Portal
- View assigned training courses
- Track individual progress
- Complete compliance training
- Access professional development opportunities
- Download certificates

#### Account Management (administrators)
- **Email invitations**: Invite drivers and office employees from the Add Driver / Add Office Employee forms (“Send account invitation” checkbox), from any existing personnel record, or in bulk from Account management
- **Self-service activation**: Recipients open a single-use activation link (expires after 24 hours by default), create and confirm their own password, and are taken straight to their role's portal. The email address is the sign-in username and the role is fixed server-side by the administrator
- **Account lifecycle**: Status, invitation date, activation date, and last login for every account, with Resend Invitation, Revoke Invitation, Reset Password, Suspend Account, and Reactivate Account actions
- **Editable email templates**: Invitation and password reset emails can be customized with dynamic placeholders
- **Development mailbox**: Until production email delivery is configured, account emails are recorded as “Simulated” in the notification outbox and shown (with their secure links) in Account management
- **Audit trail**: Every invitation, activation, suspension, reactivation, template change, and password reset is recorded in the append-only audit log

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
| `authenticated` | The real Node.js backend (`server/index.js`) started by `scripts/test-backend.js` on port 8100 against an isolated PostgreSQL database named `delgado_lms_test` | `authentication-flow`, `all-roles-login`, `backend` |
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
- `POST /api/auth/local` - Login with email/password
- `POST /api/auth/logout` - Logout
- `POST /api/auth/forgot-password` - Request password reset
- `POST /api/auth/reset-password` - Reset password with token
- `POST /api/auth/change-password` - Change password while logged in
- `GET /api/session` - Get current session user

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
- **MFA Required**: Enable `MFA_REQUIRED_FOR_ADMINS=true` in production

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


