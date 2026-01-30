-- Workspace installations (OAuth tokens)
CREATE TABLE IF NOT EXISTS workspaces (
  workspace_id TEXT PRIMARY KEY,
  workspace_name TEXT NOT NULL,
  bot_token TEXT NOT NULL,
  bot_user_id TEXT NOT NULL,
  installed_by TEXT NOT NULL,
  installed_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Workspace settings (manager mappings, config)
CREATE TABLE IF NOT EXISTS workspace_settings (
  workspace_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (workspace_id, key)
);

-- PTO requests
CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  employee_slack_id TEXT NOT NULL,
  employee_name TEXT NOT NULL,
  manager_slack_id TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  pto_type TEXT NOT NULL,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  calendar_event_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT,
  resolved_by TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT
);

-- Holidays per workspace
CREATE TABLE IF NOT EXISTS holidays (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name TEXT NOT NULL,
  date TEXT NOT NULL,
  recurring INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Audit log
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  request_id TEXT,
  action TEXT NOT NULL,
  actor_slack_id TEXT NOT NULL,
  details TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_requests_workspace ON requests(workspace_id);
CREATE INDEX IF NOT EXISTS idx_requests_workspace_status ON requests(workspace_id, status);
CREATE INDEX IF NOT EXISTS idx_requests_workspace_dates ON requests(workspace_id, start_date, end_date);
CREATE INDEX IF NOT EXISTS idx_requests_employee ON requests(workspace_id, employee_slack_id);
CREATE INDEX IF NOT EXISTS idx_holidays_workspace ON holidays(workspace_id);
CREATE INDEX IF NOT EXISTS idx_holidays_workspace_date ON holidays(workspace_id, date);
CREATE INDEX IF NOT EXISTS idx_audit_workspace ON audit_log(workspace_id);
CREATE INDEX IF NOT EXISTS idx_audit_request ON audit_log(request_id);
