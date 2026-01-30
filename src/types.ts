export type PtoType = 'vacation' | 'sick' | 'personal' | 'bereavement' | 'jury_duty' | 'other';
export type RequestStatus = 'pending' | 'approved' | 'denied' | 'cancelled';

export interface Workspace {
  workspace_id: string;
  workspace_name: string;
  bot_token: string;
  bot_user_id: string;
  installed_by: string;
  installed_at: string;
}

export interface WorkspaceSetting {
  workspace_id: string;
  key: string;
  value: string;
  updated_at: string;
}

export interface PtoRequest {
  id: string;
  workspace_id: string;
  employee_slack_id: string;
  employee_name: string;
  manager_slack_id: string;
  start_date: string;
  end_date: string;
  pto_type: PtoType;
  notes: string | null;
  status: RequestStatus;
  calendar_event_id: string | null;
  created_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
  archived: number;
  archived_at: string | null;
}

export interface Holiday {
  id: string;
  workspace_id: string;
  name: string;
  date: string;
  recurring: number;
  created_by: string;
  created_at: string;
}

export interface AuditLogEntry {
  id: number;
  workspace_id: string;
  request_id: string | null;
  action: string;
  actor_slack_id: string;
  details: string | null;
  created_at: string;
}

export interface Env {
  DB: D1Database;
  BACKUPS: R2Bucket;
  SLACK_CLIENT_ID: string;
  SLACK_CLIENT_SECRET: string;
  SLACK_SIGNING_SECRET: string;
}

export interface SlackOAuthResponse {
  ok: boolean;
  access_token: string;
  token_type: string;
  scope: string;
  bot_user_id: string;
  app_id: string;
  team: {
    id: string;
    name: string;
  };
  authed_user: {
    id: string;
  };
  error?: string;
}

export interface SlackCommandPayload {
  token: string;
  team_id: string;
  team_domain: string;
  channel_id: string;
  channel_name: string;
  user_id: string;
  user_name: string;
  command: string;
  text: string;
  response_url: string;
  trigger_id: string;
}

export interface SlackInteractionPayload {
  type: string;
  user: { id: string; name: string };
  team: { id: string };
  trigger_id: string;
  channel?: { id: string };
  message?: { ts: string };
  actions?: Array<{ action_id: string; value?: string; type: string }>;
  view?: {
    callback_id: string;
    private_metadata: string;
    state: {
      values: Record<string, Record<string, { value?: string; selected_date?: string; selected_option?: { value: string } }>>;
    };
  };
}
