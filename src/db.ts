import type { Env, PtoRequest, Workspace, Holiday, AuditLogEntry, PtoType, RequestStatus } from './types.js';

export async function getWorkspace(db: D1Database, workspaceId: string): Promise<Workspace | null> {
  return db.prepare('SELECT * FROM workspaces WHERE workspace_id = ?').bind(workspaceId).first<Workspace>();
}

export async function upsertWorkspace(db: D1Database, workspace: Workspace): Promise<void> {
  await db.prepare(`
    INSERT INTO workspaces (workspace_id, workspace_name, bot_token, bot_user_id, installed_by, installed_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(workspace_id) DO UPDATE SET
      workspace_name = excluded.workspace_name,
      bot_token = excluded.bot_token,
      bot_user_id = excluded.bot_user_id
  `).bind(
    workspace.workspace_id,
    workspace.workspace_name,
    workspace.bot_token,
    workspace.bot_user_id,
    workspace.installed_by,
    workspace.installed_at
  ).run();
}

export async function getAllWorkspaces(db: D1Database): Promise<Workspace[]> {
  const result = await db.prepare('SELECT * FROM workspaces').all<Workspace>();
  return result.results;
}

export async function getSetting(db: D1Database, workspaceId: string, key: string): Promise<string | null> {
  const row = await db.prepare('SELECT value FROM workspace_settings WHERE workspace_id = ? AND key = ?')
    .bind(workspaceId, key).first<{ value: string }>();
  return row?.value ?? null;
}

export async function setSetting(db: D1Database, workspaceId: string, key: string, value: string): Promise<void> {
  await db.prepare(`
    INSERT INTO workspace_settings (workspace_id, key, value, updated_at)
    VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(workspace_id, key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
  `).bind(workspaceId, key, value).run();
}

export async function getManagerForEmployee(db: D1Database, workspaceId: string, employeeId: string): Promise<string | null> {
  const managers = await getSetting(db, workspaceId, 'managers');
  if (!managers) return null;
  const mapping: Record<string, string> = JSON.parse(managers);
  return mapping[employeeId] ?? null;
}

export async function getAdmins(db: D1Database, workspaceId: string): Promise<string[]> {
  const admins = await getSetting(db, workspaceId, 'admins');
  if (!admins) return [];
  return JSON.parse(admins);
}

export async function createRequest(db: D1Database, params: {
  id: string;
  workspaceId: string;
  employeeSlackId: string;
  employeeName: string;
  managerSlackId: string;
  startDate: string;
  endDate: string;
  ptoType: PtoType;
  notes?: string;
}): Promise<PtoRequest> {
  await db.prepare(`
    INSERT INTO requests (id, workspace_id, employee_slack_id, employee_name, manager_slack_id, start_date, end_date, pto_type, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    params.id,
    params.workspaceId,
    params.employeeSlackId,
    params.employeeName,
    params.managerSlackId,
    params.startDate,
    params.endDate,
    params.ptoType,
    params.notes ?? null
  ).run();

  await logAudit(db, params.workspaceId, params.id, 'request_created', params.employeeSlackId,
    `PTO request created: ${params.ptoType} from ${params.startDate} to ${params.endDate}`);

  return (await getRequestById(db, params.id))!;
}

export async function getRequestById(db: D1Database, id: string): Promise<PtoRequest | null> {
  return db.prepare('SELECT * FROM requests WHERE id = ?').bind(id).first<PtoRequest>();
}

export async function updateRequestStatus(
  db: D1Database,
  id: string,
  status: RequestStatus,
  resolvedBy: string,
  calendarEventId?: string
): Promise<void> {
  if (calendarEventId) {
    await db.prepare(`
      UPDATE requests SET status = ?, resolved_at = datetime('now'), resolved_by = ?, calendar_event_id = ? WHERE id = ?
    `).bind(status, resolvedBy, calendarEventId, id).run();
  } else {
    await db.prepare(`
      UPDATE requests SET status = ?, resolved_at = datetime('now'), resolved_by = ? WHERE id = ?
    `).bind(status, resolvedBy, id).run();
  }

  const request = await getRequestById(db, id);
  if (request) {
    await logAudit(db, request.workspace_id, id, `request_${status}`, resolvedBy, `Request ${status}`);
  }
}

export async function cancelRequest(db: D1Database, id: string, cancelledBy: string): Promise<void> {
  await db.prepare(`
    UPDATE requests SET status = 'cancelled', resolved_at = datetime('now'), resolved_by = ? WHERE id = ?
  `).bind(cancelledBy, id).run();

  const request = await getRequestById(db, id);
  if (request) {
    await logAudit(db, request.workspace_id, id, 'request_cancelled', cancelledBy, 'Request cancelled');
  }
}

export async function getRequestsForEmployee(db: D1Database, workspaceId: string, employeeSlackId: string): Promise<PtoRequest[]> {
  const result = await db.prepare(`
    SELECT * FROM requests WHERE workspace_id = ? AND employee_slack_id = ? AND archived = 0 ORDER BY start_date DESC
  `).bind(workspaceId, employeeSlackId).all<PtoRequest>();
  return result.results;
}

export async function getUpcomingRequestsForEmployee(db: D1Database, workspaceId: string, employeeSlackId: string): Promise<PtoRequest[]> {
  const result = await db.prepare(`
    SELECT * FROM requests
    WHERE workspace_id = ? AND employee_slack_id = ? AND status IN ('pending', 'approved') AND end_date >= date('now') AND archived = 0
    ORDER BY start_date ASC
  `).bind(workspaceId, employeeSlackId).all<PtoRequest>();
  return result.results;
}

export async function getPendingRequestsForManager(db: D1Database, workspaceId: string, managerSlackId: string): Promise<PtoRequest[]> {
  const result = await db.prepare(`
    SELECT * FROM requests WHERE workspace_id = ? AND manager_slack_id = ? AND status = 'pending' ORDER BY created_at ASC
  `).bind(workspaceId, managerSlackId).all<PtoRequest>();
  return result.results;
}

export async function getRequestsOutToday(db: D1Database, workspaceId: string, today: string): Promise<PtoRequest[]> {
  const result = await db.prepare(`
    SELECT * FROM requests
    WHERE workspace_id = ? AND status = 'approved' AND start_date <= ? AND end_date >= ? AND archived = 0
    ORDER BY employee_name ASC
  `).bind(workspaceId, today, today).all<PtoRequest>();
  return result.results;
}

export async function getRequestsReturningTomorrow(db: D1Database, workspaceId: string, tomorrow: string): Promise<PtoRequest[]> {
  const result = await db.prepare(`
    SELECT * FROM requests
    WHERE workspace_id = ? AND status = 'approved' AND date(end_date, '+1 day') = ? AND archived = 0
    ORDER BY employee_name ASC
  `).bind(workspaceId, tomorrow).all<PtoRequest>();
  return result.results;
}

export async function getRequestsForWeek(db: D1Database, workspaceId: string, weekStart: string, weekEnd: string): Promise<PtoRequest[]> {
  const result = await db.prepare(`
    SELECT * FROM requests
    WHERE workspace_id = ? AND status = 'approved' AND start_date <= ? AND end_date >= ? AND archived = 0
    ORDER BY start_date ASC, employee_name ASC
  `).bind(workspaceId, weekEnd, weekStart).all<PtoRequest>();
  return result.results;
}

export async function archiveOldRequests(db: D1Database, cutoffDate: string): Promise<number> {
  const result = await db.prepare(`
    UPDATE requests SET archived = 1, archived_at = datetime('now')
    WHERE archived = 0 AND end_date < ? AND status IN ('approved', 'denied', 'cancelled')
  `).bind(cutoffDate).run();
  return result.meta.changes ?? 0;
}

export async function getHolidays(db: D1Database, workspaceId: string, startDate: string, endDate: string): Promise<Holiday[]> {
  const result = await db.prepare(`
    SELECT * FROM holidays
    WHERE workspace_id = ? AND (
      (recurring = 0 AND date >= ? AND date <= ?)
      OR recurring = 1
    )
    ORDER BY date ASC
  `).bind(workspaceId, startDate, endDate).all<Holiday>();
  return result.results;
}

export async function addHoliday(db: D1Database, holiday: Holiday): Promise<void> {
  await db.prepare(`
    INSERT INTO holidays (id, workspace_id, name, date, recurring, created_by)
    VALUES (?, ?, ?, ?, ?, ?)
  `).bind(
    holiday.id,
    holiday.workspace_id,
    holiday.name,
    holiday.date,
    holiday.recurring,
    holiday.created_by
  ).run();
}

export async function removeHoliday(db: D1Database, workspaceId: string, holidayId: string): Promise<void> {
  await db.prepare('DELETE FROM holidays WHERE workspace_id = ? AND id = ?').bind(workspaceId, holidayId).run();
}

export async function logAudit(
  db: D1Database,
  workspaceId: string,
  requestId: string | null,
  action: string,
  actorSlackId: string,
  details?: string
): Promise<void> {
  await db.prepare(`
    INSERT INTO audit_log (workspace_id, request_id, action, actor_slack_id, details)
    VALUES (?, ?, ?, ?, ?)
  `).bind(workspaceId, requestId, action, actorSlackId, details ?? null).run();
}

export async function getAuditLogForRequest(db: D1Database, requestId: string): Promise<AuditLogEntry[]> {
  const result = await db.prepare(`
    SELECT * FROM audit_log WHERE request_id = ? ORDER BY created_at ASC
  `).bind(requestId).all<AuditLogEntry>();
  return result.results;
}
