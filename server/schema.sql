CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'driver')),
  driver_id TEXT,
  password_hash TEXT,
  cognito_sub TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((role = 'driver' AND driver_id IS NOT NULL) OR role = 'admin')
);

CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique ON users (lower(email));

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
