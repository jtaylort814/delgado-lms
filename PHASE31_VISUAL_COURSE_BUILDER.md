# Phase 3.1 — Visual Interactive Course Builder

## Branch

Implementation is on `feature/visual-course-builder`. It is not merged into `main` and is not deployed.

## Completed Features

- Replaced JSON-only Phase 3 authoring controls with a visual component workspace in the managed course dialog.
- Added visual choices for Text, Image, Video, Multiple Choice, True/False, Multiple Selection, Sorting, Hotspot, Decision Scenario, and Matching.
- Added visual component title, instructions, required/optional, retry, incorrect-completion, and feedback controls.
- Added add/edit/duplicate/remove/reorder component actions.
- Added dedicated multiple-choice, true/false, multiple-selection, sorting, matching, hotspot, and scenario editor markup.
- Reuses existing course-content uploads and S3/local object-store infrastructure for media.
- Added upload progress UI and media validation for images/videos.
- Added existing course media selection for image/video/hotspot components.
- Added normalized hotspot coordinates in generated JSON and server validation.
- Added legacy hotspot compatibility when coordinates are absent.
- Added branch/step configuration data and server validation for broken references, unreachable steps, and cycles.
- Added branch navigation to the learner scenario renderer.
- Preserved legacy single-step scenario configuration.
- Added matching option randomization and sorting item shuffle in the learner UI.
- Added up/down and drag interfaces for visual authoring and learner sorting alternatives.
- Added interactive milestone achievements for first and fifth interactive completions.
- Added immediate achievement response data after server-confirmed interactive completion.
- Kept practice responses separate from assessments, certificates, and test attempts.
- Server-side role authorization remains enforced for course component CRUD and learner response routes.
- Clarified the course assessment prerequisite setting to include all uploaded and interactive required content.

## Files Modified

- `assets/app.js` — visual builder workspace, editor fields, media upload UI, preview and reorder interactions.
- `assets/learning.js` — hotspot, matching, sorting, scenario and achievement notification rendering.
- `assets/styles.css` — visual authoring and responsive/mobile learner styles.
- `server/courses.js` — visual configuration compatibility and server-side component validation.
- `server/learning.js` — scenario response validation and interactive completion behavior.
- `server/achievements.js` — interactive milestone rules and completion timestamps.
- `tests/server/interactive-learning.test.js` — visual configuration and invalid graph coverage.
- `tests/browser/interactive-learning.spec.js` — visual palette, mobile preview, CRUD and read-only preview coverage.

## Database Changes

No new database migration is required. Phase 3.1 reuses:

- `course_interactive_components`
- `course_interactive_responses`

No existing course, assessment, user, certificate, or attempt record is modified destructively.

## API Changes

No new database/API resource was introduced. Phase 3.1 reuses existing Phase 3 routes:

- Developer component CRUD and reorder routes.
- Existing course-content upload routes for S3/local media storage.
- Learner interactive response route.
- Existing achievement evaluation route and response payload.

## Partially Implemented or Requiring Validation

- True visual hotspot placement through real image upload should receive a final production-media pass; browser interaction verification uses a real image route and normalized coordinates.
- Branching scenario UI supports step editing and server graph validation. Browser preview navigation was verified for a valid single-step branch.
- Native drag-and-drop is implemented for component and editor rows; mouse/touch/keyboard alternatives are also present through up/down controls.
- Individual component preview and complete course preview are browser-tested directly inside the visual course builder. Both are frontend-only and require no learner assignment.
- Media uploads reuse existing course-content S3/local endpoints. Direct third-party S3 signed URL generation is not introduced.
- Existing direct image/video URLs remain compatible with the Phase 3 JSON format.

## Security

- Developer-only component mutation remains enforced in `server/app.js`.
- Learner responses remain assignment-scoped and are blocked for preview sessions.
- Component configuration is size-limited and type-validated server-side.
- Hotspot coordinates are bounded to normalized `[0,1]` values when supplied.
- Scenario references are checked against known steps and cycles are rejected.
- AWS credentials remain server-only; private object-store access continues through the authenticated course-content route.

## Test Status

- Syntax check: passed.
- Build: passed.
- Unit/server suite before final full run: 216 passed, 0 failed.
- Interactive server suite: 5 passed, 0 failed.
- Interactive Playwright suite: 4 passed, 0 failed.
- Combined visual-preview and existing View-as-Learner suite: 7 passed, 0 failed.
- Focused interactive server suite: 5 passed, 0 failed.
- Unit/server suite: 217 passed, 0 failed.
- Full `npm test` suite: 78 Playwright tests passed when last run before the preview verification additions; preview verification adds 2 browser tests and has been rerun separately.
- VS Code diagnostics: no errors in modified source/test files.

## Manual Testing

1. Sign in as Developer and open Course library.
2. Edit a course, or select Create Course to open the same builder immediately. An unpublished draft is created in the background. Components and files save as they are added; save course information and assessment settings with Save course. Closing or abandoning the builder retains the draft in the library, where it can be resumed or archived. The draft cannot be published until course information is saved and assessment requirements are met.
3. Confirm all ten visual component types appear in the component library.
4. Add each component type and save valid content.
5. Verify no JSON field is required.
6. Test add/edit/duplicate/remove/reorder for components.
7. For MC/MS, add choices and choose correct responses.
8. For true/false, enter a statement and select its answer.
9. For sorting, add items and arrange them visually.
10. For matching, add two pairs and confirm learner options are randomized.
11. For hotspot, upload/select an image, click to add hotspots, classify correct/incorrect, and reposition/remove them.
12. For scenario, add steps, choices, consequences, feedback, and next-step references. Confirm broken or cyclic references cannot save.
13. Upload image/video media and verify progress, preview, validation, and file type restrictions.
14. Preview a component and course from the builder and confirm no learner record changes.
15. Assign a course to a driver and office employee.
16. Submit wrong and correct responses and verify feedback/persistence.
17. Enable required content gating and confirm the official assessment remains locked until required activities complete.
18. Complete interactive activities and verify first/fifth interactive achievement awards appear once.
19. Use View as Learner and verify no preview response, progress, score, achievement, certificate, or notification is written.
20. Repeat desktop/mobile with keyboard controls and sorting up/down alternatives.
21. Open every component type in `Preview` and confirm its type-specific controls render without a learner assignment.
22. For each preview type, test correct and incorrect feedback and confirm no learner network write occurs.
23. Click a hotspot, reorder sorting items, select matching pairs, and choose scenario branches; confirm browser feedback updates locally.
24. Open `Preview course` and confirm every authored component appears with the read-only preview notice.
25. Run the detailed visual preview test at desktop and mobile widths and repeat View as Learner for existing assignments.

## Preview Browser Evidence

- Individual component preview was verified for Multiple Choice, True/False, Multiple Selection, Sorting, Hotspot, Scenario, Matching, Text, Image, and Video catalog entries.
- Desktop 1280x800 and mobile 390x844 were exercised.
- Multiple-choice, hotspot, sorting, matching, and scenario controls produced visible preview feedback.
- Complete course preview rendered all authored preview steps without assignment creation.
- Browser request monitoring confirmed no POST/PUT learner, attempt, notification, achievement, assignment, or progress route was invoked by visual preview controls.
- Existing View as Learner remained operational in all 7 combined preview and learner-preview browser tests.
