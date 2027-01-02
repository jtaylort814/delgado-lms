CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'driver', 'office_employee')),
  driver_id TEXT,
  office_employee_id TEXT,
  password_hash TEXT,
  cognito_sub TEXT UNIQUE,
  account_status TEXT NOT NULL DEFAULT 'active' CHECK (account_status IN ('active', 'requires_password_change', 'disabled', 'invited', 'suspended')),
  mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  mfa_method TEXT CHECK (mfa_method IN ('totp', 'sms', NULL)),
  last_login_at TIMESTAMPTZ,
  password_changed_at TIMESTAMPTZ,
  disabled_at TIMESTAMPTZ,
  disabled_reason TEXT,
  disabled_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((role = 'driver' AND driver_id IS NOT NULL) OR (role = 'office_employee' AND office_employee_id IS NOT NULL) OR role = 'admin')
);

-- Store the provider-returned username only for accounts created by LMS activation.
ALTER TABLE users ADD COLUMN IF NOT EXISTS cognito_username TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS cognito_auth_not_before TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique ON users (lower(email));

-- Additive staff access preserves existing personnel links and the base role.
ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_access TEXT NOT NULL DEFAULT 'none'
  CHECK ((staff_access = 'none') OR (staff_access = 'admin' AND role = 'office_employee')
         OR (staff_access = 'developer' AND role = 'admin'));
CREATE UNIQUE INDEX IF NOT EXISTS users_single_developer ON users (staff_access) WHERE staff_access = 'developer';


-- Password reset tokens for password reset flow
CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS password_reset_tokens_user_id ON password_reset_tokens(user_id);
CREATE INDEX IF NOT EXISTS password_reset_tokens_expires_at ON password_reset_tokens(expires_at);

-- MFA configuration for users
CREATE TABLE IF NOT EXISTS mfa_configurations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  secret TEXT NOT NULL,
  backup_codes TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Active user sessions for session management and revocation
CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  revoked_reason TEXT
);

CREATE INDEX IF NOT EXISTS user_sessions_user_id ON user_sessions(user_id);
CREATE INDEX IF NOT EXISTS user_sessions_expires_at ON user_sessions(expires_at);
CREATE INDEX IF NOT EXISTS user_sessions_revoked_at ON user_sessions(revoked_at) WHERE revoked_at IS NULL;

-- Note: Constraints for users table are already defined in CREATE TABLE statement above

-- Employee logins sign in with their employee ID as the username; email remains the unique contact address.
ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS users_username_unique ON users (lower(username)) WHERE username IS NOT NULL;

-- Invitation-based account provisioning (non-destructive migrations for existing databases)
ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS invited_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS invited_by TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS activated_at TIMESTAMPTZ;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_account_status_check;
ALTER TABLE users ADD CONSTRAINT users_account_status_check
  CHECK (account_status IN ('active', 'requires_password_change', 'disabled', 'invited', 'suspended'));

-- Single-use account activation links. Only a SHA-256 hash of the link token is stored.
CREATE TABLE IF NOT EXISTS account_invitations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  sent_to TEXT NOT NULL,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  revoked_by TEXT,
  outbox_id TEXT
);
CREATE INDEX IF NOT EXISTS account_invitations_user_id ON account_invitations(user_id);
CREATE INDEX IF NOT EXISTS account_invitations_expires_at ON account_invitations(expires_at);

-- Administrator-editable templates for account invitation and password reset emails
CREATE TABLE IF NOT EXISTS account_email_templates (
  template_key TEXT PRIMARY KEY CHECK (template_key IN ('invitation', 'password_reset')),
  name TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO account_email_templates (template_key, name, subject, body)
VALUES (
  'invitation',
  'Account invitation',
  '{{companyName}}: Activate your Training Center account',
  'Hello {{recipientName}},

You have been invited to the {{companyName}} Training Center as a {{roleName}}.

Use the secure link below to create your password and activate your account. The link can be used once and expires in {{expiresInHours}} hours.

{{activationLink}}

Your sign-in username is your email address: {{recipientEmail}}

If you were not expecting this invitation, you can ignore this message.'
)
ON CONFLICT (template_key) DO NOTHING;
INSERT INTO account_email_templates (template_key, name, subject, body)
VALUES (
  'password_reset',
  'Password reset',
  '{{companyName}}: Reset your Training Center password',
  'Hello {{recipientName}},

A password reset was requested for your {{companyName}} Training Center account ({{recipientEmail}}).

Use the secure link below to choose a new password. The link can be used once and expires in {{expiresInMinutes}} minutes.

{{resetLink}}

If you did not request a password reset, you can ignore this message and your password will stay the same.'
)
ON CONFLICT (template_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS office_employees (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL UNIQUE,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  job_title TEXT NOT NULL DEFAULT '',
  department TEXT NOT NULL DEFAULT '',
  hire_date DATE,
  employment_status TEXT NOT NULL DEFAULT 'Active',
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (employment_status IN ('Active', 'Inactive'))
);
UPDATE office_employees SET phone=regexp_replace(COALESCE(phone,''), '[^0-9]', '', 'g') WHERE COALESCE(phone,'') <> '';

CREATE TABLE IF NOT EXISTS drivers (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  truck_number TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (status IN ('Active', 'Inactive'))
);

ALTER TABLE drivers ADD COLUMN IF NOT EXISTS employee_id TEXT;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS truck_number TEXT NOT NULL DEFAULT '';
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS email TEXT NOT NULL DEFAULT '';
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS phone TEXT NOT NULL DEFAULT '';
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'Active';
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
UPDATE drivers SET phone=regexp_replace(COALESCE(phone,''), '[^0-9]', '', 'g') WHERE COALESCE(phone,'') <> '';

INSERT INTO drivers (id, employee_id, name, email, status)
SELECT u.driver_id, u.driver_id, split_part(u.email, '@', 1), u.email, 'Active'
FROM users u
WHERE u.role = 'driver' AND u.driver_id IS NOT NULL
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS question_banks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  course_name TEXT NOT NULL,
  category TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY,
  bank_id TEXT NOT NULL REFERENCES question_banks(id) ON DELETE CASCADE,
  prompt TEXT NOT NULL,
  question_type TEXT NOT NULL CHECK (question_type IN ('multiple-choice', 'true-false')),
  options JSONB NOT NULL,
  correct_answer INTEGER NOT NULL,
  explanation TEXT NOT NULL DEFAULT '',
  archived_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS questions_bank_type_active
  ON questions (bank_id, question_type) WHERE archived_at IS NULL;

CREATE TABLE IF NOT EXISTS tests (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  audience TEXT NOT NULL DEFAULT 'Both' CHECK (audience IN ('Drivers', 'Office Employees', 'Both')),
  bank_ids JSONB NOT NULL,
  multiple_choice_count INTEGER NOT NULL CHECK (multiple_choice_count >= 0),
  true_false_count INTEGER NOT NULL CHECK (true_false_count >= 0),
  randomize_questions BOOLEAN NOT NULL DEFAULT TRUE,
  randomize_answers BOOLEAN NOT NULL DEFAULT TRUE,
  passing_score INTEGER NOT NULL CHECK (passing_score BETWEEN 1 AND 100),
  time_limit_minutes INTEGER CHECK (time_limit_minutes IS NULL OR time_limit_minutes > 0),
  max_attempts INTEGER NOT NULL CHECK (max_attempts BETWEEN 1 AND 20),
  published BOOLEAN NOT NULL DEFAULT FALSE,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Courses own one dedicated question bank (question_banks.course_id) and one assessment (tests.course_id).
CREATE TABLE IF NOT EXISTS courses (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'General',
  description TEXT NOT NULL DEFAULT '',
  lesson TEXT NOT NULL DEFAULT '',
  audience TEXT NOT NULL DEFAULT 'Both' CHECK (audience IN ('Drivers', 'Office Employees', 'Both')),
  question_count INTEGER NOT NULL DEFAULT 10 CHECK (question_count >= 1),
  passing_score INTEGER NOT NULL DEFAULT 80 CHECK (passing_score BETWEEN 1 AND 100),
  random_selection BOOLEAN NOT NULL DEFAULT TRUE,
  randomize_questions BOOLEAN NOT NULL DEFAULT TRUE,
  randomize_answers BOOLEAN NOT NULL DEFAULT TRUE,
  max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 20),
  time_limit_minutes INTEGER CHECK (time_limit_minutes IS NULL OR time_limit_minutes > 0),
  created_by TEXT REFERENCES users(id),
  archived_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Course metadata carried over from the browser-local prototype (non-destructive additions)
ALTER TABLE courses ADD COLUMN IF NOT EXISTS duration_minutes INTEGER NOT NULL DEFAULT 10;
ALTER TABLE courses ADD COLUMN IF NOT EXISTS expiration_days INTEGER NOT NULL DEFAULT 365;
ALTER TABLE courses ADD COLUMN IF NOT EXISTS acknowledgment_required BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE courses ADD COLUMN IF NOT EXISTS require_uploads BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE courses ADD COLUMN IF NOT EXISTS resource_url TEXT NOT NULL DEFAULT '';
ALTER TABLE courses ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'server';

-- Training content (lessons, PDFs, presentations, videos) attached to a course. Files live in the object store.
CREATE TABLE IF NOT EXISTS course_content (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'text',
  file_name TEXT NOT NULL DEFAULT '',
  mime_type TEXT NOT NULL DEFAULT '',
  size_bytes BIGINT NOT NULL DEFAULT 0,
  object_key TEXT,
  required BOOLEAN NOT NULL DEFAULT TRUE,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS course_content_course ON course_content (course_id, position);

ALTER TABLE question_banks ADD COLUMN IF NOT EXISTS course_id TEXT REFERENCES courses(id);
CREATE UNIQUE INDEX IF NOT EXISTS question_banks_course_unique ON question_banks (course_id) WHERE course_id IS NOT NULL;
ALTER TABLE questions ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tests ADD COLUMN IF NOT EXISTS course_id TEXT REFERENCES courses(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS tests_course_unique ON tests (course_id) WHERE course_id IS NOT NULL;
-- Total question count for course assessments (0 keeps the legacy multiple-choice / true-false split).
ALTER TABLE tests ADD COLUMN IF NOT EXISTS question_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tests ADD COLUMN IF NOT EXISTS random_selection BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS test_attempts (
  id TEXT PRIMARY KEY,
  test_id TEXT REFERENCES tests(id) ON DELETE SET NULL,
  test_title TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  submitted_at TIMESTAMPTZ,
  config_snapshot JSONB NOT NULL,
  question_snapshot JSONB NOT NULL,
  answers JSONB,
  score INTEGER,
  passed BOOLEAN,
  status TEXT NOT NULL CHECK (status IN ('in-progress', 'completed', 'expired'))
);

CREATE INDEX IF NOT EXISTS test_attempts_user_test
  ON test_attempts (user_id, test_id, started_at DESC);

CREATE TABLE IF NOT EXISTS training_assignments (
  id TEXT PRIMARY KEY,
  driver_id TEXT REFERENCES drivers(id),
  office_employee_id TEXT REFERENCES office_employees(id),
  test_id TEXT NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
  due_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'Completed', 'Expired')),
  source TEXT NOT NULL DEFAULT 'Individual',
  assigned_by TEXT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS training_assignments_active_unique
  ON training_assignments (driver_id, test_id)
  WHERE status = 'Open';
ALTER TABLE training_assignments ALTER COLUMN driver_id DROP NOT NULL;
-- Imported completion records keep the score achieved in the browser-local prototype.
ALTER TABLE training_assignments ADD COLUMN IF NOT EXISTS score INTEGER;
ALTER TABLE training_assignments ADD COLUMN IF NOT EXISTS office_employee_id TEXT REFERENCES office_employees(id);

-- Course delivery records for participants (non-destructive additions). Progress through training content is
-- stored per assignment; assessment outcomes are mirrored onto the assignment so reports read one row.
ALTER TABLE training_assignments ADD COLUMN IF NOT EXISTS progress_percent INTEGER NOT NULL DEFAULT 0;
ALTER TABLE training_assignments ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;
ALTER TABLE training_assignments ADD COLUMN IF NOT EXISTS attempt_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE training_assignments ADD COLUMN IF NOT EXISTS last_attempt_at TIMESTAMPTZ;
ALTER TABLE training_assignments ADD COLUMN IF NOT EXISTS last_attempt_passed BOOLEAN;
ALTER TABLE training_assignments ADD COLUMN IF NOT EXISTS best_score INTEGER;
-- 'Failed' records an assignment whose attempts were exhausted without a passing score.
ALTER TABLE training_assignments DROP CONSTRAINT IF EXISTS training_assignments_status_check;
ALTER TABLE training_assignments ADD CONSTRAINT training_assignments_status_check
  CHECK (status IN ('Open', 'Completed', 'Expired', 'Failed', 'Canceled'));
UPDATE training_assignments SET progress_percent=100 WHERE status='Completed' AND progress_percent < 100;

ALTER TABLE test_attempts ADD COLUMN IF NOT EXISTS assignment_id TEXT REFERENCES training_assignments(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS test_attempts_assignment ON test_attempts (assignment_id) WHERE assignment_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS course_progress (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL REFERENCES training_assignments(id) ON DELETE CASCADE,
  content_id TEXT NOT NULL REFERENCES course_content(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  percent INTEGER NOT NULL DEFAULT 0 CHECK (percent BETWEEN 0 AND 100),
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (assignment_id, content_id)
);
CREATE INDEX IF NOT EXISTS course_progress_user ON course_progress (user_id, assignment_id);
-- Last saved position inside a content item (PDF page, slide, video seconds) so Resume Course can return the
-- participant to the exact place they left off rather than an estimate derived from the percentage.
ALTER TABLE course_progress ADD COLUMN IF NOT EXISTS position JSONB;

-- Phase 3 interactive lessons. Components are authored JSON and remain separate from official question banks.
CREATE TABLE IF NOT EXISTS course_interactive_components (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  component_type TEXT NOT NULL CHECK (component_type IN (
    'text', 'image', 'video', 'multiple-choice', 'true-false', 'multiple-selection',
    'sorting', 'hotspot', 'scenario', 'matching'
  )),
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  required BOOLEAN NOT NULL DEFAULT FALSE,
  position INTEGER NOT NULL DEFAULT 0,
  created_by TEXT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS course_interactive_course_position
  ON course_interactive_components (course_id, position);

-- Practice responses are assignment-scoped and are never used as official assessment attempts or certificates.
CREATE TABLE IF NOT EXISTS course_interactive_responses (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL REFERENCES training_assignments(id) ON DELETE CASCADE,
  component_id TEXT NOT NULL REFERENCES course_interactive_components(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  response JSONB NOT NULL DEFAULT '{}'::jsonb,
  correct BOOLEAN,
  completed BOOLEAN NOT NULL DEFAULT FALSE,
  attempt_count INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (assignment_id, component_id)
);
CREATE INDEX IF NOT EXISTS course_interactive_responses_user_assignment
  ON course_interactive_responses (user_id, assignment_id);

CREATE TABLE IF NOT EXISTS notification_settings (
  notification_type TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  reminder_interval_days INTEGER NOT NULL DEFAULT 3 CHECK (reminder_interval_days >= 1),
  template_subject TEXT NOT NULL DEFAULT '',
  template_body TEXT NOT NULL DEFAULT ''
);

ALTER TABLE notification_settings ADD COLUMN IF NOT EXISTS reminder_interval_days INTEGER NOT NULL DEFAULT 3;
ALTER TABLE notification_settings ADD COLUMN IF NOT EXISTS template_subject TEXT NOT NULL DEFAULT '';
ALTER TABLE notification_settings ADD COLUMN IF NOT EXISTS template_body TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS notification_templates (
  id TEXT PRIMARY KEY,
  notification_type TEXT NOT NULL CHECK (notification_type IN ('assignment','upcoming','overdue','completion','recurring')),
  name TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  reminders JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by TEXT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notification_reminders (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL REFERENCES training_assignments(id) ON DELETE CASCADE,
  template_id TEXT NOT NULL REFERENCES notification_templates(id) ON DELETE CASCADE,
  driver_id TEXT REFERENCES drivers(id),
  office_employee_id TEXT REFERENCES office_employees(id),
  course_id TEXT NOT NULL,
  notification_type TEXT NOT NULL,
  scheduled_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Sent','Canceled','Failed')),
  notification_key TEXT NOT NULL UNIQUE,
  sent_at TIMESTAMPTZ,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS notification_reminders_due
  ON notification_reminders (status, scheduled_at);
ALTER TABLE tests ADD COLUMN IF NOT EXISTS audience TEXT NOT NULL DEFAULT 'Both';
ALTER TABLE notification_reminders ADD COLUMN IF NOT EXISTS office_employee_id TEXT REFERENCES office_employees(id);

INSERT INTO notification_settings (notification_type, enabled, reminder_interval_days, template_subject, template_body)
VALUES
  ('assignment', TRUE, 3, 'Delgado Logistics: New training assignment', 'Hello {{driverName}}, you have been assigned {{courseName}}. Due date: {{dueDate}}. LMS: {{lmsLink}}'),
  ('upcoming', TRUE, 3, 'Delgado Logistics: Training deadline approaching', 'Hello {{driverName}}, {{courseName}} is due {{dueDate}}. LMS: {{lmsLink}}'),
  ('overdue', TRUE, 1, 'Delgado Logistics: Overdue training', 'Hello {{driverName}}, {{courseName}} was due {{dueDate}}. LMS: {{lmsLink}}'),
  ('completion', TRUE, 3, 'Delgado Logistics: Training completed', 'Hello {{driverName}}, you successfully completed {{courseName}}.'),
  ('remedial', TRUE, 3, 'Delgado Logistics: Remedial training required', 'Hello {{driverName}}, {{courseName}} requires remedial training. LMS: {{lmsLink}}'),
  ('recurring', TRUE, 30, 'Delgado Logistics: Recurring training requirement', 'Hello {{driverName}}, recurring training is due for {{courseName}} on {{dueDate}}. LMS: {{lmsLink}}')
ON CONFLICT (notification_type) DO NOTHING;

INSERT INTO notification_templates (id, notification_type, name, subject, body, enabled, reminders, created_by)
SELECT 'template-assignment-default', 'assignment', 'New assignment',
       'Delgado Logistics: New training assignment',
       'Hello {{driverName}}, you have been assigned {{courseName}} on {{assignmentDate}}. Due date: {{dueDate}}. Log in: {{lmsLoginLink}}',
       TRUE, '[]'::jsonb, NULL
WHERE NOT EXISTS (SELECT 1 FROM notification_templates WHERE id='template-assignment-default');

INSERT INTO notification_templates (id, notification_type, name, subject, body, enabled, reminders, created_by)
SELECT 'template-upcoming-default', 'upcoming', 'Upcoming due date',
       'Delgado Logistics: Training deadline approaching',
       'Hello {{driverName}}, {{courseName}} is due on {{dueDate}}. Log in: {{lmsLoginLink}}',
       TRUE, '[{"amount":3,"unit":"days"}]'::jsonb, NULL
WHERE NOT EXISTS (SELECT 1 FROM notification_templates WHERE id='template-upcoming-default');

INSERT INTO notification_templates (id, notification_type, name, subject, body, enabled, reminders, created_by)
SELECT 'template-overdue-default', 'overdue', 'Overdue assignment',
       'Delgado Logistics: Overdue training',
       'Hello {{driverName}}, {{courseName}} was due on {{dueDate}}. Log in: {{lmsLoginLink}}',
       TRUE, '[{"amount":1,"unit":"days","recurring":true}]'::jsonb, NULL
WHERE NOT EXISTS (SELECT 1 FROM notification_templates WHERE id='template-overdue-default');

INSERT INTO notification_templates (id, notification_type, name, subject, body, enabled, reminders, created_by)
SELECT 'template-completion-default', 'completion', 'Course completion',
       'Delgado Logistics: Training completed',
       'Hello {{driverName}}, you successfully completed {{courseName}} on {{assignmentDate}}.',
       TRUE, '[]'::jsonb, NULL
WHERE NOT EXISTS (SELECT 1 FROM notification_templates WHERE id='template-completion-default');

CREATE TABLE IF NOT EXISTS notification_outbox (
  id TEXT PRIMARY KEY,
  notification_type TEXT NOT NULL,
  driver_id TEXT REFERENCES drivers(id),
  office_employee_id TEXT REFERENCES office_employees(id),
  course_id TEXT,
  recipient TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  delivery_status TEXT NOT NULL DEFAULT 'Simulated' CHECK (delivery_status IN ('Simulated', 'Sent', 'Failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ,
  notification_key TEXT NOT NULL UNIQUE
);
ALTER TABLE notification_outbox ADD COLUMN IF NOT EXISTS office_employee_id TEXT REFERENCES office_employees(id);
ALTER TABLE notification_outbox ADD COLUMN IF NOT EXISTS ses_message_id TEXT;
ALTER TABLE notification_outbox DROP CONSTRAINT IF EXISTS notification_outbox_delivery_status_check;
ALTER TABLE notification_outbox ADD CONSTRAINT notification_outbox_delivery_status_check
  CHECK (delivery_status IN ('Simulated', 'Sending', 'Sent', 'Failed'));
-- Pre-existing reminder records were generated by the simulator. Never send them automatically.
ALTER TABLE notification_reminders ADD COLUMN IF NOT EXISTS worker_enabled BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor_id TEXT,
  actor_name TEXT NOT NULL DEFAULT 'System',
  action TEXT NOT NULL,
  affected_record TEXT NOT NULL,
  affected_record_type TEXT,
  affected_user_id TEXT,
  status TEXT NOT NULL DEFAULT 'success' CHECK (status IN ('success', 'failure', 'denied')),
  denial_reason TEXT,
  previous_values JSONB,
  updated_values JSONB,
  ip_address TEXT,
  user_agent TEXT
);

ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS affected_record_type TEXT;
ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS affected_user_id TEXT;
ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'success';
ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS denial_reason TEXT;
ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS ip_address TEXT;
ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS user_agent TEXT;

CREATE INDEX IF NOT EXISTS audit_events_occurred_at ON audit_events (occurred_at DESC);
CREATE INDEX IF NOT EXISTS audit_events_action ON audit_events (action);
CREATE INDEX IF NOT EXISTS audit_events_affected_record ON audit_events (affected_record);
CREATE INDEX IF NOT EXISTS audit_events_affected_user_id ON audit_events (affected_user_id);
CREATE INDEX IF NOT EXISTS audit_events_actor_id ON audit_events (actor_id);
CREATE INDEX IF NOT EXISTS audit_events_status ON audit_events (status);

-- Operational telemetry deliberately contains no request payloads, user identifiers or error text.
CREATE TABLE IF NOT EXISTS operation_errors (
  id TEXT PRIMARY KEY,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  severity TEXT NOT NULL,
  component TEXT NOT NULL,
  error_code TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS operation_errors_occurred_at ON operation_errors (occurred_at DESC);

CREATE TABLE IF NOT EXISTS operation_job_runs (
  id TEXT PRIMARY KEY,
  job_name TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL,
  finished_at TIMESTAMPTZ,
  duration_ms INTEGER,
  status TEXT NOT NULL,
  next_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS operation_job_runs_started_at ON operation_job_runs (started_at DESC);

CREATE OR REPLACE FUNCTION prevent_audit_event_changes()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Audit events are append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_events_append_only_update ON audit_events;
CREATE TRIGGER audit_events_append_only_update
BEFORE UPDATE ON audit_events
FOR EACH ROW EXECUTE FUNCTION prevent_audit_event_changes();

DROP TRIGGER IF EXISTS audit_events_append_only_delete ON audit_events;
CREATE TRIGGER audit_events_append_only_delete
BEFORE DELETE ON audit_events
FOR EACH ROW EXECUTE FUNCTION prevent_audit_event_changes();

-- Developer-only "View as learner" previews. Each row binds a short-lived, read-only preview of one
-- driver's or office employee's training portal to the Developer's own authenticated account. The
-- learner's credentials and sign-in session are never involved; the preview is tracked here so the
-- server can enforce expiry and read-only access on every request and audit the full lifecycle.
CREATE TABLE IF NOT EXISTS learner_preview_sessions (
  id TEXT PRIMARY KEY,
  developer_user_id TEXT NOT NULL REFERENCES users(id),
  learner_user_id TEXT NOT NULL REFERENCES users(id),
  learner_role TEXT NOT NULL CHECK (learner_role IN ('driver', 'office_employee')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  ended_at TIMESTAMPTZ,
  end_reason TEXT,
  ip_address TEXT,
  user_agent TEXT
);

CREATE INDEX IF NOT EXISTS learner_preview_sessions_active
  ON learner_preview_sessions (developer_user_id) WHERE ended_at IS NULL;

-- Learner gamification (Phase 2). Every award is derived from the learner's verified training records
-- (training_assignments / test_attempts) and persisted once per learner and achievement; the unique
-- constraints make duplicate awards impossible even under concurrent evaluation. The badge catalogue
-- itself lives in server/achievements.js so criteria are reviewed in code.
CREATE TABLE IF NOT EXISTS learner_achievements (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  achievement_key TEXT NOT NULL,
  earned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  awarded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  source_assignment_id TEXT REFERENCES training_assignments(id) ON DELETE SET NULL,
  evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
  acknowledged_at TIMESTAMPTZ,
  UNIQUE (user_id, achievement_key)
);
CREATE INDEX IF NOT EXISTS learner_achievements_user ON learner_achievements (user_id, earned_at DESC);

-- Monthly learning and safety challenges configured by administrators. The rule is evaluated against the
-- learner's completions inside the period; criteria never reward speed, only verified, on-record training.
CREATE TABLE IF NOT EXISTS learning_challenges (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  challenge_type TEXT NOT NULL CHECK (challenge_type IN ('learning', 'safety')),
  audience TEXT NOT NULL DEFAULT 'Both' CHECK (audience IN ('Drivers', 'Office Employees', 'Both')),
  rule_type TEXT NOT NULL CHECK (rule_type IN ('completed_courses', 'on_time_completions', 'first_attempt_passes', 'category_completions', 'high_scores')),
  target INTEGER NOT NULL CHECK (target BETWEEN 1 AND 50),
  rule_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by TEXT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (period_end >= period_start)
);
CREATE INDEX IF NOT EXISTS learning_challenges_period ON learning_challenges (period_start, period_end) WHERE active;

CREATE TABLE IF NOT EXISTS learner_challenge_completions (
  id TEXT PRIMARY KEY,
  challenge_id TEXT NOT NULL REFERENCES learning_challenges(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  completed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  awarded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
  acknowledged_at TIMESTAMPTZ,
  UNIQUE (challenge_id, user_id)
);
CREATE INDEX IF NOT EXISTS learner_challenge_completions_user ON learner_challenge_completions (user_id);

-- Personal learning goals a learner sets for themselves. Progress counts only completions recorded after the
-- goal was created; "clear_assigned" snapshots the open assignments at creation time.
CREATE TABLE IF NOT EXISTS learner_goals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  goal_type TEXT NOT NULL CHECK (goal_type IN ('complete_courses', 'clear_assigned')),
  target INTEGER NOT NULL CHECK (target BETWEEN 1 AND 50),
  category TEXT,
  target_date DATE,
  assignment_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'achieved', 'archived')),
  achieved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS learner_goals_user ON learner_goals (user_id) WHERE status = 'active';
