import type { Env, SlackCommandPayload, SlackInteractionPayload, SlackOAuthResponse, Workspace } from './types.js';
import { verifySlackRequest, handleSlashCommand, handleInteraction, slackApi } from './slack.js';
import * as db from './db.js';
import { getTodayISO, getTomorrowISO, getWeekBoundsISO, getArchiveCutoffDate, formatDateRange } from './dates.js';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/oauth/install') {
      return handleOAuthInstall(env);
    }

    if (url.pathname === '/oauth/callback') {
      return handleOAuthCallback(request, env);
    }

    if (url.pathname === '/slack/commands') {
      return handleCommands(request, env);
    }

    if (url.pathname === '/slack/interactions') {
      return handleInteractions(request, env);
    }

    if (url.pathname === '/health') {
      return new Response('OK', { status: 200 });
    }

    return new Response('Not Found', { status: 404 });
  },

  async scheduled(event: ScheduledEvent, env: Env): Promise<void> {
    const workspaces = await db.getAllWorkspaces(env.DB);

    for (const workspace of workspaces) {
      try {
        await sendDailyDigest(workspace, env);

        const dayOfWeek = new Date().getDay();
        if (dayOfWeek === 1) {
          await sendWeeklyDigest(workspace, env);
        }
      } catch (error) {
        console.error(`Digest failed for workspace ${workspace.workspace_id}:`, error);
      }
    }

    await runArchiveJob(env);
    await runBackupJob(env);
  },
};

function handleOAuthInstall(env: Env): Response {
  const scopes = 'chat:write,commands,users:read';
  const redirectUri = `https://pto-bot.YOUR_DOMAIN.workers.dev/oauth/callback`;
  const url = `https://slack.com/oauth/v2/authorize?client_id=${env.SLACK_CLIENT_ID}&scope=${scopes}&redirect_uri=${encodeURIComponent(redirectUri)}`;
  return Response.redirect(url, 302);
}

async function handleOAuthCallback(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const error = url.searchParams.get('error');

  if (error) {
    return new Response(`Installation cancelled: ${error}`, { status: 400 });
  }

  if (!code) {
    return new Response('Missing code parameter', { status: 400 });
  }

  const redirectUri = `https://pto-bot.YOUR_DOMAIN.workers.dev/oauth/callback`;

  const tokenResponse = await fetch('https://slack.com/api/oauth.v2.access', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.SLACK_CLIENT_ID,
      client_secret: env.SLACK_CLIENT_SECRET,
      code,
      redirect_uri: redirectUri,
    }),
  });

  const data = await tokenResponse.json() as SlackOAuthResponse;

  if (!data.ok) {
    return new Response(`OAuth error: ${data.error}`, { status: 400 });
  }

  await db.upsertWorkspace(env.DB, {
    workspace_id: data.team.id,
    workspace_name: data.team.name,
    bot_token: data.access_token,
    bot_user_id: data.bot_user_id,
    installed_by: data.authed_user.id,
    installed_at: new Date().toISOString(),
  });

  const admins = await db.getAdmins(env.DB, data.team.id);
  if (admins.length === 0) {
    await db.setSetting(env.DB, data.team.id, 'admins', JSON.stringify([data.authed_user.id]));
  }

  return new Response(`
    <html>
      <body style="font-family: system-ui; text-align: center; padding: 50px;">
        <h1>PTO Bot Installed</h1>
        <p>The bot has been added to ${data.team.name}.</p>
        <p>Run <code>/pto-admin</code> to configure manager mappings.</p>
      </body>
    </html>
  `, {
    headers: { 'Content-Type': 'text/html' },
  });
}

async function handleCommands(request: Request, env: Env): Promise<Response> {
  if (!await verifySlackRequest(request, env.SLACK_SIGNING_SECRET)) {
    return new Response('Invalid signature', { status: 401 });
  }

  const formData = await request.formData();
  const payload: SlackCommandPayload = {
    token: formData.get('token') as string,
    team_id: formData.get('team_id') as string,
    team_domain: formData.get('team_domain') as string,
    channel_id: formData.get('channel_id') as string,
    channel_name: formData.get('channel_name') as string,
    user_id: formData.get('user_id') as string,
    user_name: formData.get('user_name') as string,
    command: formData.get('command') as string,
    text: formData.get('text') as string,
    response_url: formData.get('response_url') as string,
    trigger_id: formData.get('trigger_id') as string,
  };

  return handleSlashCommand(payload, env);
}

async function handleInteractions(request: Request, env: Env): Promise<Response> {
  if (!await verifySlackRequest(request, env.SLACK_SIGNING_SECRET)) {
    return new Response('Invalid signature', { status: 401 });
  }

  const formData = await request.formData();
  const payloadStr = formData.get('payload') as string;
  const payload: SlackInteractionPayload = JSON.parse(payloadStr);

  return handleInteraction(payload, env);
}

async function sendDailyDigest(workspace: Workspace, env: Env): Promise<void> {
  const digestChannel = await db.getSetting(env.DB, workspace.workspace_id, 'digest_channel');
  if (!digestChannel) return;

  const today = getTodayISO();
  const tomorrow = getTomorrowISO();

  const outToday = await db.getRequestsOutToday(env.DB, workspace.workspace_id, today);
  const returningTomorrow = await db.getRequestsReturningTomorrow(env.DB, workspace.workspace_id, tomorrow);

  if (outToday.length === 0 && returningTomorrow.length === 0) return;

  const blocks: object[] = [
    {
      type: 'header',
      text: { type: 'plain_text', text: "Who's Out - Daily Update", emoji: false },
    },
  ];

  if (outToday.length > 0) {
    const list = outToday.map(r => `<@${r.employee_slack_id}> - ${r.pto_type}`).join('\n');
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: `*Out Today (${outToday.length}):*\n${list}` },
    });
  }

  if (returningTomorrow.length > 0) {
    const list = returningTomorrow.map(r => `<@${r.employee_slack_id}>`).join(', ');
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: `*Returning Tomorrow:*\n${list}` },
    });
  }

  await slackApi(workspace.bot_token, 'chat.postMessage', {
    channel: digestChannel,
    text: `Daily OOO Update: ${outToday.length} out today`,
    blocks,
  });
}

async function sendWeeklyDigest(workspace: Workspace, env: Env): Promise<void> {
  const digestChannel = await db.getSetting(env.DB, workspace.workspace_id, 'digest_channel');
  if (!digestChannel) return;

  const { weekStart, weekEnd } = getWeekBoundsISO();
  const requests = await db.getRequestsForWeek(env.DB, workspace.workspace_id, weekStart, weekEnd);

  const blocks: object[] = [
    {
      type: 'header',
      text: { type: 'plain_text', text: "Who's Out This Week", emoji: false },
    },
  ];

  if (requests.length === 0) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: 'No scheduled time off this week.' },
    });
  } else {
    const lines = requests.map(r => {
      const dateRange = formatDateRange(r.start_date, r.end_date);
      return `<@${r.employee_slack_id}> - ${r.pto_type} (${dateRange})`;
    });
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: lines.join('\n') },
    });
  }

  await slackApi(workspace.bot_token, 'chat.postMessage', {
    channel: digestChannel,
    text: `Weekly OOO Update: ${requests.length} scheduled absences`,
    blocks,
  });
}

async function runArchiveJob(env: Env): Promise<void> {
  const cutoff = getArchiveCutoffDate(365);
  const archived = await db.archiveOldRequests(env.DB, cutoff);
  if (archived > 0) {
    console.log(`Archived ${archived} old requests`);
  }
}

async function runBackupJob(env: Env): Promise<void> {
  const today = getTodayISO();
  const key = `backups/pto-bot-${today}.sql`;

  const tables = ['workspaces', 'workspace_settings', 'requests', 'holidays', 'audit_log'];
  let backup = `-- PTO Bot Backup ${today}\n\n`;

  for (const table of tables) {
    const result = await env.DB.prepare(`SELECT * FROM ${table}`).all();
    if (result.results.length > 0) {
      backup += `-- ${table}\n`;
      for (const row of result.results) {
        const values = Object.values(row as object).map(v =>
          v === null ? 'NULL' : typeof v === 'string' ? `'${v.replace(/'/g, "''")}'` : v
        ).join(', ');
        backup += `INSERT INTO ${table} VALUES (${values});\n`;
      }
      backup += '\n';
    }
  }

  await env.BACKUPS.put(key, backup);
  console.log(`Backup saved to R2: ${key}`);
}
