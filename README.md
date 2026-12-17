# Delgado Logistics LMS

A responsive fleet-safety training prototype with a managed course library, mixed-media content, resumable progress, assignments, reports, certificates, and an authenticated Question Bank and Test Builder backend.

## Run the browser-local prototype

Requirements: Node.js 20+ and npm.

```sh
npm install
npm start
```

Open `http://localhost:8000`. The existing GitHub Pages workflow continues to build and publish this static prototype.

The original course library, assignments, driver demo switch, reports, and certificates remain browser-local: course metadata and progress use localStorage; uploaded content uses IndexedDB. This demo mode is not authenticated and is not suitable for real employee records.

### Existing training features

### Office employee training

The LMS now includes office employee records with employee ID, contact details, job title, department, hire date, and Active/Inactive employment status. Courses can target Drivers, Office Employees, or Both, and office assignments support individual, bulk, and department-based assignment workflows.

Office employee accounts can complete assigned assessments and review training history. Deactivation or deletion preserves required training and audit records; deletion is blocked or converted to deactivation when historical assignments exist.

Hire dates are displayed as MM/DD/YYYY with a calendar picker and stored internally as YYYY-MM-DD. US phone numbers are displayed as `(XXX) XXX-XXXX` and stored internally as normalized 10-digit strings.

Administrators can create courses with required or optional lesson text, PDF documents, PPTX presentations, MP4 narrated presentations, and configurable multiple-choice assessments. Course content can be reordered, appended, or removed, and drivers can resume progress after reloads. Required content must be completed before the course assessment unlocks.

Administrators can assign courses to fictional drivers with due dates, expiration dates, monthly/quarterly/annual recurrence, passing scores, and attempt limits. The prototype tracks completion and remedial history, exports a CSV register, and provides printable HTML completion certificates. Failed assessments can create remedial assignments; passing recurring assignments can schedule the next occurrence.

## Run the authenticated backend locally

The backend runs locally with PostgreSQL, local-only demo sign-in, and local file storage. It needs no AWS account or paid services.

```sh
cp .env.example .env
npm run db:up
npm run start:backend
```

Open `http://127.0.0.1:8000`. Local credentials:

- Administrator: `admin@delgado.local` / `local-only-change-me`
- Driver: `driver@delgado.local` / `local-only-change-me`

These are development-only credentials; change them in `.env` before sharing a local environment. `npm run db:down` stops PostgreSQL and preserves its local Docker volume.

### Question Bank and Test Builder

The authenticated administrator dashboard can create, edit, duplicate, archive, restore, and delete multiple-choice and true/false questions; organize them into named banks by course and category; filter and search them; and import CSV files. Tests can draw configured counts from multiple banks, randomize question and answer order, set passing scores, time limits, and attempt limits, preview, and publish.

The API selects each attempt on the server, returns no answer keys to drivers, checks time and attempt limits, and grades submissions server-side. PostgreSQL stores test settings and immutable question, answer-key, and scoring snapshots for attempts, so later edits or deletion do not rewrite completed records. Publishing is rejected if the selected banks do not contain enough active questions of each requested type.

CSV headers:

```csv
question,type,option_a,option_b,option_c,option_d,correct_answer,explanation
```

`type` is `multiple-choice` or `true-false`. For multiple choice, `correct_answer` is a letter (`A`–`F`), option number (`1`–`6`), or exact option text. For true/false, use `True` or `False`. True/false questions use the standard `True` and `False` options.

## AWS deployment configuration

No AWS resources are provisioned or deployed by this branch. The backend is designed to run as a Node service alongside PostgreSQL (for example, on ECS with RDS), with:

- PostgreSQL via `DATABASE_URL`; set `PG_SSL=true` for a TLS connection.
- Cognito Hosted UI authorization-code sign-in with PKCE. Set `AUTH_MODE=cognito`, `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, `COGNITO_DOMAIN`, and `COGNITO_REDIRECT_URI`. The optional app-client secret stays server-side. Local password sign-in is disabled in production.
- Cognito users explicitly allow-listed in PostgreSQL. After applying the database schema, grant a user with `npm run provision:cognito-user -- <email> <admin|driver> <cognito-sub> [driver-id]`.
- An object-store adapter that uses local disk by default and Amazon S3 when `S3_BUCKET` and `AWS_REGION` are configured. S3 access uses the AWS SDK credential chain and server-side encryption; use a least-privilege task role in AWS.

The static GitHub Pages deployment does not host this API. To enable authenticated Question Bank and Test Builder workflows, deploy the Node backend and static assets together on a same-origin HTTPS host, configure the database and Cognito, and provision authorized users. Existing course editing, course assignments, course progress, and course-file uploads are still the browser-local prototype and have not been migrated to PostgreSQL/S3 by this change.

## Tests

```sh
npm test
npm run test:unit
npm run test:e2e
```

Backend API tests use PGlite, a local embedded PostgreSQL-compatible test database; they do not require Docker, AWS credentials, or cloud resources. Playwright covers both the preserved prototype and the authenticated administrator/driver test flow.

## Existing integration boundaries

The prototype still does not provide legacy `.ppt` conversion, cross-device course/assignment synchronization, permanent course-file retention, malware scanning, production certificate signatures, or McLeod and Samsara integrations. The new backend persists its own test-bank, configuration, score, and attempt records; it does not migrate browser-local course records.
