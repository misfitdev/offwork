import type { Env, SlackCommandPayload, SlackInteractionPayload, PtoType } from './types.js';
import * as db from './db.js';
import { formatDateRange, calculateDays } from './dates.js';

const PTO_TYPES: PtoType[] = ['vacation', 'sick', 'personal', 'bereavement', 'jury_duty', 'other'];

function formatPtoType(ptoType: string): string {
  return ptoType.charAt(0).toUpperCase() + ptoType.slice(1).replace('_', ' ');
}

export async function verifySlackRequest(request: Request, signingSecret: string): Promise<boolean> {
  const timestamp = request.headers.get('x-slack-request-timestamp');
  const signature = request.headers.get('x-slack-signature');

  if (!timestamp || !signature) return false;

  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - parseInt(timestamp)) > 300) return false;

  const body = await request.clone().text();
  const sigBasestring = `v0:${timestamp}:${body}`;

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(signingSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signatureBuffer = await crypto.subtle.sign('HMAC', key, encoder.encode(sigBasestring));
  const computedSignature = 'v0=' + Array.from(new Uint8Array(signatureBuffer))
    .map(b => b.toString(16).padStart(2, '0')).join('');

  return computedSignature === signature;
}

export async function slackApi(token: string, method: string, body: object): Promise<Response> {
  return fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

export async function handleSlashCommand(payload: SlackCommandPayload, env: Env): Promise<Response> {
  const workspace = await db.getWorkspace(env.DB, payload.team_id);
  if (!workspace) {
    return jsonResponse({ text: 'Workspace not configured. Please reinstall the app.' });
  }

  if (payload.command !== '/pto') {
    return jsonResponse({ text: 'Unknown command' });
  }

  const args = payload.text.trim().split(/\s+/);
  const subcommand = args[0]?.toLowerCase() || '';

  switch (subcommand) {
    case '':
      return handlePtoRequest(payload, workspace.bot_token, env);
    case 'cancel':
      return handlePtoCancel(payload, workspace.bot_token, env);
    case 'status':
      return handlePtoStatus(payload, workspace.bot_token, env);
    case 'admin':
      return handlePtoAdmin(payload, workspace.bot_token, env, args.slice(1));
    case 'help':
      return handlePtoHelp();
    default:
      return jsonResponse({
        text: `Unknown subcommand: \`${subcommand}\`. Try \`/pto help\` for usage.`,
      });
  }
}

function handlePtoHelp(): Response {
  return jsonResponse({
    text: `*/pto* - Request and manage time off

*Commands:*
- \`/pto\` - Request new time off
- \`/pto cancel\` - Cancel upcoming PTO
- \`/pto status\` - View your upcoming PTO

*Admin commands:*
- \`/pto admin set-manager @employee @manager\`
- \`/pto admin add-admin @user\`
- \`/pto admin add-holiday\`
- \`/pto admin set-digest-channel #channel\``,
  });
}

async function handlePtoRequest(payload: SlackCommandPayload, botToken: string, env: Env): Promise<Response> {
  const typeOptions = PTO_TYPES.map(type => ({
    text: { type: 'plain_text' as const, text: formatPtoType(type) },
    value: type,
  }));

  await slackApi(botToken, 'views.open', {
    trigger_id: payload.trigger_id,
    view: {
      type: 'modal',
      callback_id: 'pto_request_modal',
      title: { type: 'plain_text', text: 'Request Time Off' },
      submit: { type: 'plain_text', text: 'Submit' },
      close: { type: 'plain_text', text: 'Cancel' },
      blocks: [
        {
          type: 'input',
          block_id: 'start_date_block',
          element: {
            type: 'datepicker',
            action_id: 'start_date',
            placeholder: { type: 'plain_text', text: 'Select start date' },
          },
          label: { type: 'plain_text', text: 'Start Date' },
        },
        {
          type: 'input',
          block_id: 'end_date_block',
          element: {
            type: 'datepicker',
            action_id: 'end_date',
            placeholder: { type: 'plain_text', text: 'Select end date' },
          },
          label: { type: 'plain_text', text: 'End Date' },
        },
        {
          type: 'input',
          block_id: 'pto_type_block',
          element: {
            type: 'static_select',
            action_id: 'pto_type',
            placeholder: { type: 'plain_text', text: 'Select PTO type' },
            options: typeOptions,
          },
          label: { type: 'plain_text', text: 'Type of Time Off' },
        },
        {
          type: 'input',
          block_id: 'notes_block',
          optional: true,
          element: {
            type: 'plain_text_input',
            action_id: 'notes',
            multiline: true,
            placeholder: { type: 'plain_text', text: 'Any additional notes (optional)' },
          },
          label: { type: 'plain_text', text: 'Notes' },
        },
      ],
    },
  });

  return new Response('', { status: 200 });
}

async function handlePtoCancel(payload: SlackCommandPayload, botToken: string, env: Env): Promise<Response> {
  const requests = await db.getUpcomingRequestsForEmployee(env.DB, payload.team_id, payload.user_id);

  if (requests.length === 0) {
    return jsonResponse({ text: 'You have no upcoming PTO requests to cancel.' });
  }

  const options = requests.map(r => ({
    text: { type: 'plain_text' as const, text: `${formatDateRange(r.start_date, r.end_date)} - ${formatPtoType(r.pto_type)}` },
    value: r.id,
  }));

  await slackApi(botToken, 'views.open', {
    trigger_id: payload.trigger_id,
    view: {
      type: 'modal',
      callback_id: 'cancel_pto_modal',
      title: { type: 'plain_text', text: 'Cancel PTO' },
      submit: { type: 'plain_text', text: 'Cancel Request' },
      close: { type: 'plain_text', text: 'Back' },
      blocks: [
        {
          type: 'input',
          block_id: 'request_block',
          element: {
            type: 'static_select',
            action_id: 'request_id',
            placeholder: { type: 'plain_text', text: 'Select request to cancel' },
            options,
          },
          label: { type: 'plain_text', text: 'Select Request' },
        },
      ],
    },
  });

  return new Response('', { status: 200 });
}

async function handlePtoStatus(payload: SlackCommandPayload, botToken: string, env: Env): Promise<Response> {
  const requests = await db.getUpcomingRequestsForEmployee(env.DB, payload.team_id, payload.user_id);

  if (requests.length === 0) {
    return jsonResponse({ text: 'You have no upcoming PTO requests.' });
  }

  const lines = requests.map(r => {
    const dateRange = formatDateRange(r.start_date, r.end_date);
    const status = r.status === 'pending' ? '(pending approval)' : '';
    return `- ${dateRange} - ${formatPtoType(r.pto_type)} ${status}`;
  });

  return jsonResponse({
    text: `*Your upcoming PTO:*\n${lines.join('\n')}`,
  });
}

async function handlePtoAdmin(payload: SlackCommandPayload, botToken: string, env: Env, args: string[]): Promise<Response> {
  const admins = await db.getAdmins(env.DB, payload.team_id);
  const isAdmin = admins.includes(payload.user_id);
  const isManagerOf = await getReportsForManager(env.DB, payload.team_id, payload.user_id);

  if (!isAdmin && isManagerOf.length === 0) {
    return jsonResponse({ text: 'You do not have admin permissions.' });
  }

  const subcommand = args[0]?.toLowerCase() || '';

  switch (subcommand) {
    case 'set-manager':
      return handleSetManager(payload, env, args, isAdmin);
    case 'add-admin':
      if (!isAdmin) return jsonResponse({ text: 'Only admins can add other admins.' });
      return handleAddAdmin(payload, env, args);
    case 'add-holiday':
      if (!isAdmin) return jsonResponse({ text: 'Only admins can manage holidays.' });
      return handleAddHoliday(payload, botToken);
    case 'set-digest-channel':
      if (!isAdmin) return jsonResponse({ text: 'Only admins can set the digest channel.' });
      return handleSetDigestChannel(payload, env, args);
    default:
      return jsonResponse({
        text: `*PTO Admin Commands:*
- \`/pto admin set-manager @employee @manager\`
- \`/pto admin add-admin @user\`
- \`/pto admin add-holiday\`
- \`/pto admin set-digest-channel #channel\``,
      });
  }
}

async function handleSetManager(payload: SlackCommandPayload, env: Env, args: string[], isAdmin: boolean): Promise<Response> {
  if (args.length < 3) {
    return jsonResponse({ text: 'Usage: `/pto admin set-manager @employee @manager`' });
  }

  const employeeMatch = args[1].match(/<@([A-Z0-9]+)/);
  const managerMatch = args[2].match(/<@([A-Z0-9]+)/);

  if (!employeeMatch || !managerMatch) {
    return jsonResponse({ text: 'Please mention both employee and manager with @' });
  }

  const employeeId = employeeMatch[1];
  const managerId = managerMatch[1];

  const managersJson = await db.getSetting(env.DB, payload.team_id, 'managers') || '{}';
  const managers: Record<string, string> = JSON.parse(managersJson);
  managers[employeeId] = managerId;
  await db.setSetting(env.DB, payload.team_id, 'managers', JSON.stringify(managers));

  return jsonResponse({ text: `Set <@${managerId}> as manager for <@${employeeId}>` });
}

async function handleAddAdmin(payload: SlackCommandPayload, env: Env, args: string[]): Promise<Response> {
  if (args.length < 2) {
    return jsonResponse({ text: 'Usage: `/pto admin add-admin @user`' });
  }

  const userMatch = args[1].match(/<@([A-Z0-9]+)/);
  if (!userMatch) {
    return jsonResponse({ text: 'Please mention the user with @' });
  }

  const userId = userMatch[1];
  const admins = await db.getAdmins(env.DB, payload.team_id);
  if (!admins.includes(userId)) {
    admins.push(userId);
    await db.setSetting(env.DB, payload.team_id, 'admins', JSON.stringify(admins));
  }

  return jsonResponse({ text: `<@${userId}> is now an admin` });
}

async function handleAddHoliday(payload: SlackCommandPayload, botToken: string): Promise<Response> {
  await slackApi(botToken, 'views.open', {
    trigger_id: payload.trigger_id,
    view: {
      type: 'modal',
      callback_id: 'add_holiday_modal',
      title: { type: 'plain_text', text: 'Add Holiday' },
      submit: { type: 'plain_text', text: 'Add' },
      close: { type: 'plain_text', text: 'Cancel' },
      blocks: [
        {
          type: 'input',
          block_id: 'name_block',
          element: {
            type: 'plain_text_input',
            action_id: 'name',
            placeholder: { type: 'plain_text', text: 'e.g., Christmas Day' },
          },
          label: { type: 'plain_text', text: 'Holiday Name' },
        },
        {
          type: 'input',
          block_id: 'date_block',
          element: {
            type: 'datepicker',
            action_id: 'date',
          },
          label: { type: 'plain_text', text: 'Date' },
        },
        {
          type: 'input',
          block_id: 'recurring_block',
          element: {
            type: 'static_select',
            action_id: 'recurring',
            options: [
              { text: { type: 'plain_text', text: 'One-time' }, value: '0' },
              { text: { type: 'plain_text', text: 'Recurring annually' }, value: '1' },
            ],
          },
          label: { type: 'plain_text', text: 'Recurrence' },
        },
      ],
    },
  });

  return new Response('', { status: 200 });
}

async function handleSetDigestChannel(payload: SlackCommandPayload, env: Env, args: string[]): Promise<Response> {
  if (args.length < 2) {
    return jsonResponse({ text: 'Usage: `/pto admin set-digest-channel #channel`' });
  }

  const channelMatch = args[1].match(/<#([A-Z0-9]+)/);
  if (!channelMatch) {
    return jsonResponse({ text: 'Please mention the channel with #' });
  }

  const channelId = channelMatch[1];
  await db.setSetting(env.DB, payload.team_id, 'digest_channel', channelId);

  return jsonResponse({ text: `Digest channel set to <#${channelId}>` });
}

async function getReportsForManager(database: D1Database, workspaceId: string, managerId: string): Promise<string[]> {
  const managersJson = await db.getSetting(database, workspaceId, 'managers') || '{}';
  const managers: Record<string, string> = JSON.parse(managersJson);
  return Object.entries(managers).filter(([, m]) => m === managerId).map(([e]) => e);
}

export async function handleInteraction(payload: SlackInteractionPayload, env: Env): Promise<Response> {
  const workspace = await db.getWorkspace(env.DB, payload.team.id);
  if (!workspace) {
    return jsonResponse({ text: 'Workspace not configured.' });
  }

  if (payload.type === 'block_actions' && payload.actions) {
    const action = payload.actions[0];
    if (action.action_id === 'approve_pto') {
      return handleApprove(payload, workspace.bot_token, env);
    }
    if (action.action_id === 'deny_pto') {
      return handleDenyModal(payload, workspace.bot_token, env);
    }
  }

  if (payload.type === 'view_submission' && payload.view) {
    if (payload.view.callback_id === 'pto_request_modal') {
      return handlePtoSubmission(payload, workspace.bot_token, env);
    }
    if (payload.view.callback_id === 'deny_reason_modal') {
      return handleDenySubmission(payload, workspace.bot_token, env);
    }
    if (payload.view.callback_id === 'cancel_pto_modal') {
      return handleCancelSubmission(payload, workspace.bot_token, env);
    }
    if (payload.view.callback_id === 'add_holiday_modal') {
      return handleHolidaySubmission(payload, env);
    }
  }

  return new Response('', { status: 200 });
}

async function handlePtoSubmission(payload: SlackInteractionPayload, botToken: string, env: Env): Promise<Response> {
  const values = payload.view!.state.values;
  const startDate = values.start_date_block.start_date.selected_date!;
  const endDate = values.end_date_block.end_date.selected_date!;
  const ptoType = values.pto_type_block.pto_type.selected_option!.value as PtoType;
  const notes = values.notes_block.notes.value;

  if (startDate > endDate) {
    return jsonResponse({
      response_action: 'errors',
      errors: { end_date_block: 'End date must be on or after start date' },
    });
  }

  const managerId = await db.getManagerForEmployee(env.DB, payload.team.id, payload.user.id);
  if (!managerId) {
    return jsonResponse({
      response_action: 'errors',
      errors: { start_date_block: 'No manager configured. Ask an admin to run /pto admin set-manager' },
    });
  }

  const userInfoResp = await slackApi(botToken, 'users.info', { user: payload.user.id });
  const userInfo = await userInfoResp.json() as { user?: { real_name?: string; name?: string } };
  const employeeName = userInfo.user?.real_name || userInfo.user?.name || 'Unknown';

  const requestId = crypto.randomUUID();
  const request = await db.createRequest(env.DB, {
    id: requestId,
    workspaceId: payload.team.id,
    employeeSlackId: payload.user.id,
    employeeName,
    managerSlackId: managerId,
    startDate,
    endDate,
    ptoType,
    notes: notes || undefined,
  });

  const days = calculateDays(startDate, endDate);
  const dayLabel = days === 1 ? 'day' : 'days';
  const dateRange = formatDateRange(startDate, endDate);

  await slackApi(botToken, 'chat.postMessage', {
    channel: payload.user.id,
    text: `Your ${formatPtoType(ptoType)} request for ${dateRange} has been submitted to <@${managerId}> for approval.`,
  });

  const blocks = [
    {
      type: 'header',
      text: { type: 'plain_text', text: 'PTO Request', emoji: false },
    },
    {
      type: 'section',
      fields: [
        { type: 'mrkdwn', text: `*From:*\n<@${payload.user.id}>` },
        { type: 'mrkdwn', text: `*Type:*\n${formatPtoType(ptoType)}` },
        { type: 'mrkdwn', text: `*Dates:*\n${dateRange} (${days} ${dayLabel})` },
      ],
    },
  ];

  if (notes) {
    blocks.push({
      type: 'section',
      fields: [{ type: 'mrkdwn', text: `*Notes:*\n${notes}` }],
    });
  }

  blocks.push({
    type: 'actions',
    // @ts-expect-error block_id is valid
    block_id: `pto_action_${requestId}`,
    elements: [
      {
        type: 'button',
        text: { type: 'plain_text', text: 'Approve' },
        style: 'primary',
        action_id: 'approve_pto',
        value: requestId,
      },
      {
        type: 'button',
        text: { type: 'plain_text', text: 'Deny' },
        style: 'danger',
        action_id: 'deny_pto',
        value: requestId,
      },
    ],
  });

  await slackApi(botToken, 'chat.postMessage', {
    channel: managerId,
    text: `PTO request from <@${payload.user.id}>: ${formatPtoType(ptoType)} ${dateRange}`,
    blocks,
  });

  return jsonResponse({ response_action: 'clear' });
}

async function handleApprove(payload: SlackInteractionPayload, botToken: string, env: Env): Promise<Response> {
  const requestId = payload.actions![0].value!;
  const request = await db.getRequestById(env.DB, requestId);

  if (!request || request.status !== 'pending') {
    return jsonResponse({ text: 'This request has already been processed.' });
  }

  await db.updateRequestStatus(env.DB, requestId, 'approved', payload.user.id);

  const dateRange = formatDateRange(request.start_date, request.end_date);

  await slackApi(botToken, 'chat.postMessage', {
    channel: request.employee_slack_id,
    text: `Your time off from ${dateRange} has been approved by <@${payload.user.id}>.`,
  });

  if (payload.channel && payload.message) {
    await slackApi(botToken, 'chat.update', {
      channel: payload.channel.id,
      ts: payload.message.ts,
      text: 'PTO Request - Approved',
      blocks: [
        {
          type: 'section',
          text: { type: 'mrkdwn', text: `*PTO Request - Approved*\n<@${request.employee_slack_id}> - ${dateRange}\nApproved by <@${payload.user.id}>` },
        },
      ],
    });
  }

  return new Response('', { status: 200 });
}

async function handleDenyModal(payload: SlackInteractionPayload, botToken: string, env: Env): Promise<Response> {
  const requestId = payload.actions![0].value!;
  const request = await db.getRequestById(env.DB, requestId);

  if (!request || request.status !== 'pending') {
    return jsonResponse({ text: 'This request has already been processed.' });
  }

  await slackApi(botToken, 'views.open', {
    trigger_id: payload.trigger_id,
    view: {
      type: 'modal',
      callback_id: 'deny_reason_modal',
      private_metadata: JSON.stringify({
        requestId,
        channelId: payload.channel?.id,
        messageTs: payload.message?.ts,
      }),
      title: { type: 'plain_text', text: 'Deny PTO Request' },
      submit: { type: 'plain_text', text: 'Deny' },
      close: { type: 'plain_text', text: 'Cancel' },
      blocks: [
        {
          type: 'section',
          text: { type: 'mrkdwn', text: `Denying request from <@${request.employee_slack_id}>` },
        },
        {
          type: 'input',
          block_id: 'reason_block',
          optional: true,
          element: {
            type: 'plain_text_input',
            action_id: 'reason',
            multiline: true,
            placeholder: { type: 'plain_text', text: 'Reason for denial (optional)' },
          },
          label: { type: 'plain_text', text: 'Reason' },
        },
      ],
    },
  });

  return new Response('', { status: 200 });
}

async function handleDenySubmission(payload: SlackInteractionPayload, botToken: string, env: Env): Promise<Response> {
  const metadata = JSON.parse(payload.view!.private_metadata);
  const { requestId, channelId, messageTs } = metadata;
  const reason = payload.view!.state.values.reason_block.reason.value;

  const request = await db.getRequestById(env.DB, requestId);
  if (!request || request.status !== 'pending') {
    return jsonResponse({ response_action: 'clear' });
  }

  await db.updateRequestStatus(env.DB, requestId, 'denied', payload.user.id);

  const dateRange = formatDateRange(request.start_date, request.end_date);
  const reasonText = reason ? `\nReason: ${reason}` : '';

  await slackApi(botToken, 'chat.postMessage', {
    channel: request.employee_slack_id,
    text: `Your time off request for ${dateRange} has been denied by <@${payload.user.id}>.${reasonText}`,
  });

  if (channelId && messageTs) {
    await slackApi(botToken, 'chat.update', {
      channel: channelId,
      ts: messageTs,
      text: 'PTO Request - Denied',
      blocks: [
        {
          type: 'section',
          text: { type: 'mrkdwn', text: `*PTO Request - Denied*\n<@${request.employee_slack_id}> - ${dateRange}\nDenied by <@${payload.user.id}>` },
        },
      ],
    });
  }

  return jsonResponse({ response_action: 'clear' });
}

async function handleCancelSubmission(payload: SlackInteractionPayload, botToken: string, env: Env): Promise<Response> {
  const requestId = payload.view!.state.values.request_block.request_id.selected_option!.value;
  const request = await db.getRequestById(env.DB, requestId);

  if (!request) {
    return jsonResponse({ response_action: 'clear' });
  }

  const isOwner = request.employee_slack_id === payload.user.id;
  const admins = await db.getAdmins(env.DB, payload.team.id);
  const isAdmin = admins.includes(payload.user.id);
  const isManager = request.manager_slack_id === payload.user.id;

  if (!isOwner && !isAdmin && !isManager) {
    return jsonResponse({
      response_action: 'errors',
      errors: { request_block: 'You do not have permission to cancel this request' },
    });
  }

  await db.cancelRequest(env.DB, requestId, payload.user.id);

  const dateRange = formatDateRange(request.start_date, request.end_date);
  await slackApi(botToken, 'chat.postMessage', {
    channel: request.employee_slack_id,
    text: `Your PTO request for ${dateRange} has been cancelled${isOwner ? '' : ` by <@${payload.user.id}>`}.`,
  });

  return jsonResponse({ response_action: 'clear' });
}

async function handleHolidaySubmission(payload: SlackInteractionPayload, env: Env): Promise<Response> {
  const values = payload.view!.state.values;
  const name = values.name_block.name.value!;
  const date = values.date_block.date.selected_date!;
  const recurring = values.recurring_block.recurring.selected_option!.value === '1';

  await db.addHoliday(env.DB, {
    id: crypto.randomUUID(),
    workspace_id: payload.team.id,
    name,
    date,
    recurring: recurring ? 1 : 0,
    created_by: payload.user.id,
    created_at: new Date().toISOString(),
  });

  return jsonResponse({ response_action: 'clear' });
}

function jsonResponse(body: object): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
  });
}
