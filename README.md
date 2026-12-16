# Delgado Logistics LMS

A browser-based fleet safety training prototype with a managed course library, mixed-media content, resumable progress, assessment controls, recurring assignments, remedial training, reports, and downloadable completion certificates.

## Run locally

Requirements: Node.js 20+ and npm.

```sh
npm install
npm start
```

Open `http://localhost:8000`. The application is also available through the GitHub Actions Pages workflow.

## Training content management

Administrators can create courses containing:

- Required or optional lesson text
- Multiple PDF documents rendered with PDF.js
- Multiple `.pptx` presentations rendered locally from slide text and embedded images
- Multiple `.mp4` narrated presentations with playback progress
- Multiple-choice assessments with configurable pass scores and attempt limits

Administrators can edit existing courses to append files individually or in batches, remove individual files, change whether each file is mandatory, and reorder training content. The course library displays each attached filename and file type. Course metadata and file sequence persist in localStorage; uploaded file data persists in IndexedDB across page reloads and browser restarts.

Uploaded files are stored in browser IndexedDB. Course metadata and progress are stored in localStorage. Drivers can resume where they stopped, and required PDF, PPTX, video, and text content must be completed before an assessment unlocks. PDF and PPTX navigation is sequential; video seeking ahead is prevented.

The PPTX viewer is intentionally a browser-native, content-preserving preview rather than a PowerPoint fidelity renderer. Complex layouts, animations, embedded fonts, and embedded media may display differently.

## Assignments and records

Administrators can:

- Assign a course to a fictional driver
- Set due and expiration dates
- Establish monthly, quarterly, or annual recurrence
- Preview courses before assignment
- Set minimum passing scores and maximum attempts
- Review completion, score, attempt, and remedial history
- Export the training register as CSV

Failed assessments automatically create a remedial assignment when the configured attempt limit is reached. Passing a recurring assignment schedules the next occurrence. Completion certificates are downloadable as self-contained HTML and printable.

## Tests

```sh
npm test
npm run test:unit
npm run test:e2e
```

The unit suite validates course, assignment, progress, scoring, recurrence, remedial, persistence, and CSV behavior. The Playwright suite launches real Chromium and verifies PDF, PPTX, and MP4 uploads, preview playback, assessment gating, resume-after-reload, completion, and certificate download.

## Backend and integration boundaries

This static prototype intentionally does not claim to provide production compliance controls.

The following require a backend server, database, or third-party service:

- Legacy `.ppt` conversion to PPTX or PDF
- Cross-device or cross-browser storage and synchronization
- Permanent file retention, backup, retention policies, and malware scanning
- Authentication, authorization, and role security
- Tamper-resistant audit records and immutable completion evidence
- Server-side assessment enforcement and trusted completion timestamps
- Production certificate signatures and certificate verification
- McLeod and Samsara integrations
- Company-managed identity, notification, and document-management systems

The browser-local implementation is suitable for demonstrations only. Do not enter real employee data, credentials, company documents, or proprietary training content.
