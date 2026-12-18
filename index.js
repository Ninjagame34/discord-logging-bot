require('dotenv').config();

const {
  Client,
  EmbedBuilder,
  GatewayIntentBits,
  Partials,
  SlashCommandBuilder,
  ChannelType,
  PermissionFlagsBits,
} = require('discord.js');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');

const { DISCORD_TOKEN } = process.env;
const CONFIG_PATH = process.env.BOT_CONFIG_PATH || path.join(__dirname, '..', 'bot-config.json');
const oauthClientId = process.env.DISCORD_CLIENT_ID;
const oauthClientSecret = process.env.DISCORD_CLIENT_SECRET;
const oauthRedirectUri = process.env.DISCORD_REDIRECT_URI || 'http://localhost:3000/auth/callback';
const dashboardPublicUrl = process.env.DASHBOARD_PUBLIC_URL;
let botConfig = { logChannelId: process.env.LOG_CHANNEL_ID, guilds: {} };
try {
  botConfig = { ...botConfig, ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) };
} catch { /* Use LOG_CHANNEL_ID from .env on first start. */ }
botConfig.guilds ||= {};
const logChannelForGuild = guildId => botConfig.guilds[guildId]?.logChannelId || botConfig.logChannelId;
const LOG_TOGGLES = ['messageDelete', 'messageEdit', 'memberJoin', 'memberLeave', 'ban', 'unban', 'nickname', 'roleChange', 'voiceJoinLeave', 'voiceMove', 'voiceMuteDeafen', 'screenShare'];
const logEnabled = (guildId, key) => botConfig.guilds[guildId]?.paused !== true && botConfig.guilds[guildId]?.logging?.[key] !== false;
const canManageSettings = interaction => interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)
  || Boolean(botConfig.guilds[interaction.guildId]?.moderatorRoleId && interaction.member?.roles?.cache?.has(botConfig.guilds[interaction.guildId].moderatorRoleId));
const DASHBOARD_PORT = Number(process.env.PORT || process.env.DASHBOARD_PORT || 3000);
const DASHBOARD_HOST = process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1';
const recentEvents = [];
const dashboardSessions = new Map();
const pendingOAuthStates = new Map();
const startedAt = Date.now();
let botReady = false;

if (!DISCORD_TOKEN || !botConfig.logChannelId) {
  console.error('Missing DISCORD_TOKEN or LOG_CHANNEL_ID. Copy .env.example to .env and fill them in.');
  process.exit(1);
}
if (process.env.NODE_ENV === 'production' && (!oauthClientSecret || !dashboardPublicUrl?.startsWith('https://') || !oauthRedirectUri.startsWith('https://'))) {
  console.error('Public mode requires DISCORD_CLIENT_SECRET, an https:// DISCORD_REDIRECT_URI, and an https:// DASHBOARD_PUBLIC_URL.');
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildVoiceStates,
  ],
  partials: [Partials.Channel, Partials.Message],
});

const COLORS = {
  info: 0x3498db,
  warning: 0xf1c40f,
  danger: 0xe74c3c,
  success: 0x2ecc71,
};

function shorten(value, max = 1000) {
  if (!value) return '*No text content*';
  const safe = value.replace(/@/g, '@\u200b');
  return safe.length > max ? `${safe.slice(0, max - 1)}…` : safe;
}

async function sendLog({ guildId, toggle, title, description, color = COLORS.info, fields = [] }) {
  if (toggle && !logEnabled(guildId, toggle)) return;
  recentEvents.unshift({ guildId, title, description, fields, color, timestamp: new Date().toISOString() });
  if (recentEvents.length > 100) recentEvents.pop();
  try {
    const channelId = logChannelForGuild(guildId);
    const channel = await client.channels.fetch(channelId);
    if (!channel?.isTextBased() || !channel.send) {
      console.error('LOG_CHANNEL_ID must point to a text channel the bot can access.');
      return;
    }

    const embed = new EmbedBuilder()
      .setColor(color)
      .setTitle(title)
      .setDescription(description)
      .addFields(fields)
      .setTimestamp();

    await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
  } catch (error) {
    console.error('Could not send a log entry:', error.message);
  }
}

client.once('ready', () => {
  botReady = true;
  console.log(`Logging bot is online as ${client.user.tag}`);
  for (const guild of client.guilds.cache.values()) registerGuildCommands(guild);
});

const slashCommands = [
  new SlashCommandBuilder().setName('ping').setDescription('Check whether Ninja 34 Logs Bot is responding.'),
  new SlashCommandBuilder().setName('status').setDescription('Show the bot status and configured log channel.'),
  new SlashCommandBuilder().setName('help').setDescription('Show the available Ninja 34 Logs Bot commands.'),
  new SlashCommandBuilder()
    .setName('setlogchannel')
    .setDescription('Choose where server activity logs are posted.')
    .setDefaultMemberPermissions(null)
    .addChannelOption(option => option.setName('channel').setDescription('Text channel for bot logs.')
      .addChannelTypes(ChannelType.GuildText).setRequired(true)),
  new SlashCommandBuilder()
    .setName('setmoderatorrole')
    .setDescription('Allow a role to manage this bot’s logging settings.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addRoleOption(option => option.setName('role').setDescription('Role to allow to manage bot settings.').setRequired(true)),
].map(command => command.toJSON());

async function registerGuildCommands(guild) {
  try {
    await client.application.commands.set(slashCommands, guild.id);
    console.log(`Registered slash commands in ${guild.name}`);
  } catch (error) {
    console.error(`Could not register slash commands in ${guild.name}:`, error.message);
  }
}

client.on('guildCreate', registerGuildCommands);

client.on('interactionCreate', async interaction => {
  if (!interaction.isChatInputCommand()) return;
  if (interaction.commandName === 'ping') {
    await interaction.reply({ content: `Pong! ${client.ws.ping} ms`, ephemeral: true });
    return;
  }
  if (interaction.commandName === 'help') {
    await interaction.reply({
      content: '**Ninja 34 Logs Bot commands**\n`/ping` — check response time\n`/status` — see bot status and log channel\n`/setlogchannel #channel` — change the log destination (Manage Server or configured moderator role)\n`/setmoderatorrole @role` — allow a role to manage logging settings (Manage Server required)\nUse the dashboard to switch individual log events on or off.',
      ephemeral: true,
    });
    return;
  }
  if (interaction.commandName === 'status') {
    await interaction.reply({
      content: `**Ninja 34 Logs Bot:** ${client.isReady() ? 'Online' : 'Connecting'}\n**Servers:** ${client.guilds.cache.size}\n**Log channel:** ${logChannelForGuild(interaction.guildId) ? `<#${logChannelForGuild(interaction.guildId)}>` : 'Not set'}`,
      ephemeral: true,
    });
    return;
  }
  if (interaction.commandName === 'setlogchannel') {
    if (!canManageSettings(interaction)) return interaction.reply({ content: 'You need Manage Server or the configured moderator role to do that.', ephemeral: true });
    const channel = interaction.options.getChannel('channel', true);
    const me = interaction.guild?.members.me;
    if (!channel.isTextBased() || !me || !channel.permissionsFor(me)?.has([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.EmbedLinks,
    ])) {
      await interaction.reply({ content: 'I need View Channel, Send Messages, and Embed Links in that channel.', ephemeral: true });
      return;
    }
    try {
      botConfig.guilds[interaction.guildId] = { ...botConfig.guilds[interaction.guildId], logChannelId: channel.id };
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(botConfig, null, 2));
      await interaction.reply({ content: `Log destination set to ${channel}.`, ephemeral: true });
    } catch (error) {
      await interaction.reply({ content: 'I could not save that setting. Check that the bot folder is writable.', ephemeral: true });
      console.error('Could not save log channel setting:', error.message);
    }
  }
  if (interaction.commandName === 'setmoderatorrole') {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return interaction.reply({ content: 'Only someone with Manage Server can set the bot moderator role.', ephemeral: true });
    const role = interaction.options.getRole('role', true);
    if (role.managed || role.id === interaction.guildId) return interaction.reply({ content: 'Choose a regular server role, not a managed integration role.', ephemeral: true });
    try {
      botConfig.guilds[interaction.guildId] = { ...botConfig.guilds[interaction.guildId], moderatorRoleId: role.id };
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(botConfig, null, 2));
      await interaction.reply({ content: `${role} can now manage Ninja 34 Logs Bot settings, such as the log channel. This does not grant Discord moderation permissions.`, allowedMentions: { parse: [] }, ephemeral: true });
    } catch (error) {
      await interaction.reply({ content: 'I could not save that role. Check that the bot folder is writable.', ephemeral: true });
      console.error('Could not save moderator role:', error.message);
    }
  }
});

// Local-only dashboard: it never exposes the bot token and is reachable only from this PC.
const dashboardRoot = path.join(__dirname, '..', 'dashboard');
const dashboardServer = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://localhost:${DASHBOARD_PORT}`);
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Referrer-Policy', 'no-referrer');
  const localHosts = [`localhost:${DASHBOARD_PORT}`, `127.0.0.1:${DASHBOARD_PORT}`];
  const allowedHosts = [...localHosts, ...(dashboardPublicUrl ? [new URL(dashboardPublicUrl).host.toLowerCase()] : [])];
  if (!allowedHosts.includes((request.headers.host || '').toLowerCase())) return response.writeHead(421).end('Unknown host');
  const sendJson = (data, status = 200) => {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify(data));
  };
  const cookies = Object.fromEntries((request.headers.cookie || '').split(';').map(part => part.trim().split('=').map(decodeURIComponent)).filter(parts => parts.length === 2));
  const session = dashboardSessions.get(cookies.ninja_session);
  const allowedOrigins = [`http://localhost:${DASHBOARD_PORT}`, `http://127.0.0.1:${DASHBOARD_PORT}`, ...(dashboardPublicUrl ? [dashboardPublicUrl] : [])];
  const validOrigin = !request.headers.origin || allowedOrigins.includes(request.headers.origin);
  const localWrite = request.method === 'POST' && validOrigin;
  const manageGuild = id => Boolean(session && session.expires > Date.now() && session.guilds?.some(g => g.id === id && ((BigInt(g.permissions) & 0x20n) !== 0n || (BigInt(g.permissions) & 0x8n) !== 0n)));
  const secureCookie = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  const readBody = () => new Promise((resolve, reject) => {
    let body = '';
    request.on('data', chunk => { body += chunk; if (body.length > 4096) reject(new Error('Request too large')); });
    request.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch { reject(new Error('Invalid request')); } });
    request.on('error', reject);
  });

  if (url.pathname === '/login' && request.method === 'GET') {
    if (!oauthClientId || !oauthClientSecret) return sendJson({ error: 'Add DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET to the private .env file first.' }, 503);
    const state = randomBytes(24).toString('hex');
    pendingOAuthStates.set(state, Date.now() + 5 * 60_000);
    response.writeHead(302, {
      Location: `https://discord.com/oauth2/authorize?${new URLSearchParams({ client_id: oauthClientId, redirect_uri: oauthRedirectUri, response_type: 'code', scope: 'identify guilds', state })}`,
      'Set-Cookie': `ninja_oauth_state=${state}; HttpOnly; SameSite=Lax; Path=/; Max-Age=300${secureCookie}`,
      'Cache-Control': 'no-store',
    }).end();
    return;
  }
  if (url.pathname === '/auth/callback' && request.method === 'GET') {
    const state = url.searchParams.get('state');
    const expires = pendingOAuthStates.get(state);
    pendingOAuthStates.delete(state);
    response.setHeader('Set-Cookie', 'ninja_oauth_state=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
    if (!state || cookies.ninja_oauth_state !== state || !expires || expires < Date.now() || !url.searchParams.get('code')) return sendJson({ error: 'Discord sign-in expired or was cancelled. Please try again.' }, 400);
    try {
      const tokenResponse = await fetch('https://discord.com/api/oauth2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: oauthClientId, client_secret: oauthClientSecret, grant_type: 'authorization_code', code: url.searchParams.get('code'), redirect_uri: oauthRedirectUri }) });
      const token = await tokenResponse.json();
      if (!tokenResponse.ok) throw new Error('Discord could not complete sign-in.');
      const headers = { Authorization: `Bearer ${token.access_token}` };
      const [userResponse, guildsResponse] = await Promise.all([fetch('https://discord.com/api/users/@me', { headers }), fetch('https://discord.com/api/users/@me/guilds', { headers })]);
      if (!userResponse.ok || !guildsResponse.ok) throw new Error('Discord did not return your account and server list.');
      const user = await userResponse.json();
      const guilds = (await guildsResponse.json()).filter(g => ((BigInt(g.permissions) & 0x20n) !== 0n || (BigInt(g.permissions) & 0x8n) !== 0n) && client.guilds.cache.has(g.id));
      const sid = randomBytes(32).toString('hex');
      dashboardSessions.set(sid, { user: { id: user.id, username: user.global_name || user.username, avatar: user.avatar }, guilds, expires: Date.now() + 6 * 60 * 60_000 });
      response.writeHead(302, { Location: '/', 'Set-Cookie': [`ninja_oauth_state=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureCookie}`, `ninja_session=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=21600${secureCookie}`], 'Cache-Control': 'no-store' }).end();
    } catch (error) { sendJson({ error: error.message }, 400); }
    return;
  }
  if (url.pathname === '/api/session' && request.method === 'GET') {
    return sendJson(session && session.expires > Date.now() ? { user: session.user } : { user: null });
  }
  if (url.pathname === '/api/status' && request.method === 'GET') {
    return sendJson({ online: botReady && client.isReady(), botName: client.user?.username ?? 'Ninja 34 Logs Bot', serverCount: client.guilds.cache.size, clientId: oauthClientId || '', uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000) });
  }
  if (url.pathname === '/api/guilds' && request.method === 'GET') {
    if (!session || session.expires < Date.now()) return sendJson({ error: 'Sign in with Discord first.' }, 401);
    return sendJson(session.guilds.map(g => ({ id: g.id, name: g.name, icon: g.icon, logChannelId: logChannelForGuild(g.id) || '' })));
  }
  if (url.pathname === '/api/channels' && request.method === 'GET') {
    const guildId = url.searchParams.get('guild');
    if (!manageGuild(guildId)) return sendJson({ error: 'You need Manage Server permission in this server.' }, 403);
    const guild = client.guilds.cache.get(guildId);
    const me = guild?.members.me;
    if (!guild || !me) return sendJson({ error: 'The bot is not in that server.' }, 404);
    const channels = await guild.channels.fetch();
    return sendJson(channels.filter(ch => ch?.type === ChannelType.GuildText && ch.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])).map(ch => ({ id: ch.id, name: ch.name })));
  }
  if (url.pathname === '/api/settings' && request.method === 'GET') {
    const guildId = url.searchParams.get('guild');
    if (!manageGuild(guildId)) return sendJson({ error: 'You need Manage Server permission in this server.' }, 403);
    const guildSettings = botConfig.guilds[guildId] || {};
    return sendJson({ paused: guildSettings.paused === true, logging: Object.fromEntries(LOG_TOGGLES.map(key => [key, guildSettings.logging?.[key] !== false])) });
  }
  if (url.pathname === '/api/settings' && localWrite) {
    if (!session || session.expires < Date.now()) return sendJson({ error: 'Sign in with Discord first.' }, 401);
    try {
      const { guildId, logging, paused } = await readBody();
      if (!manageGuild(guildId)) return sendJson({ error: 'You need Manage Server permission in this server.' }, 403);
      const safeLogging = Object.fromEntries(LOG_TOGGLES.map(key => [key, logging?.[key] !== false]));
      botConfig.guilds[guildId] = { ...botConfig.guilds[guildId], logging: safeLogging, paused: paused === true };
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(botConfig, null, 2));
      return sendJson({ saved: true, paused: paused === true, logging: safeLogging });
    } catch (error) { return sendJson({ error: error.message }, 400); }
  }
  if (url.pathname === '/api/events' && request.method === 'GET') {
    const guildId = url.searchParams.get('guild');
    if (!manageGuild(guildId)) return sendJson({ error: 'Sign in with Discord and select a server you manage.' }, 403);
    return sendJson(recentEvents.filter(event => event.guildId === guildId));
  }
  if (url.pathname === '/api/log-channel' && localWrite) {
    if (!session || session.expires < Date.now()) return sendJson({ error: 'Sign in with Discord first.' }, 401);
    try {
      const { guildId, channelId } = await readBody();
      if (!manageGuild(guildId)) return sendJson({ error: 'You need Manage Server permission in this server.' }, 403);
      const guild = client.guilds.cache.get(guildId);
      const channel = guild?.channels.cache.get(channelId);
      const me = guild?.members.me;
      if (!channel || channel.type !== ChannelType.GuildText || !me || !channel.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) return sendJson({ error: 'Choose a text channel the bot can view and post in.' }, 400);
      botConfig.guilds[guildId] = { ...botConfig.guilds[guildId], logChannelId: channelId };
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(botConfig, null, 2));
      return sendJson({ saved: true });
    } catch (error) { return sendJson({ error: error.message }, 400); }
  }
  if (url.pathname === '/logout' && localWrite) {
    if (cookies.ninja_session) dashboardSessions.delete(cookies.ninja_session);
    response.writeHead(303, { Location: '/', 'Set-Cookie': 'ninja_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' }).end();
    return;
  }
  const policyPages = { '/privacy': 'privacy.html', '/privacy.html': 'privacy.html', '/terms': 'terms.html', '/terms.html': 'terms.html' };
  if (request.method === 'GET' && policyPages[url.pathname]) {
    fs.readFile(path.join(__dirname, '..', 'policies', policyPages[url.pathname]), (error, content) => {
      if (error) return response.writeHead(404).end('Page not found');
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300' }).end(content);
    });
    return;
  }
  if (request.method !== 'GET') return sendJson({ error: 'Not found' }, 404);
  fs.readFile(path.join(dashboardRoot, 'index.html'), (error, content) => {
    if (error) return response.writeHead(500).end('Dashboard file is missing');
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(content);
  });
});
dashboardServer.listen(DASHBOARD_PORT, DASHBOARD_HOST, () => {
  console.log(dashboardPublicUrl ? `Dashboard: ${dashboardPublicUrl}` : `Local dashboard: http://localhost:${DASHBOARD_PORT}`);
});

client.on('messageDelete', async (message) => {
  if (!message.guild || message.author?.bot) return;
  if (message.partial) {
    await sendLog({
      guildId: message.guild.id,
      toggle: 'messageDelete',
      title: 'Message deleted',
      color: COLORS.danger,
      description: 'A message was deleted, but Discord did not provide its cached content.',
      fields: [
        { name: 'Channel', value: `<#${message.channelId}>`, inline: true },
        { name: 'Message ID', value: message.id, inline: true },
      ],
    });
    return;
  }

  await sendLog({
    guildId: message.guild.id,
    toggle: 'messageDelete',
    title: 'Message deleted',
    color: COLORS.danger,
    description: shorten(message.content),
    fields: [
      { name: 'Author', value: message.author ? `${message.author.tag} (${message.author.id})` : 'Unknown', inline: true },
      { name: 'Channel', value: `<#${message.channelId}>`, inline: true },
    ],
  });
});

client.on('messageUpdate', async (oldMessage, newMessage) => {
  if (!newMessage.guild || newMessage.author?.bot) return;
  if (oldMessage.partial || newMessage.partial) {
    try {
      if (oldMessage.partial) await oldMessage.fetch();
      if (newMessage.partial) await newMessage.fetch();
    } catch {
      return;
    }
  }
  if (oldMessage.content === newMessage.content) return;

  await sendLog({
    guildId: newMessage.guild.id,
    toggle: 'messageEdit',
    title: 'Message edited',
    color: COLORS.warning,
    fields: [
      { name: 'Author', value: newMessage.author ? `${newMessage.author.tag} (${newMessage.author.id})` : 'Unknown', inline: true },
      { name: 'Channel', value: `<#${newMessage.channelId}>`, inline: true },
      { name: 'Before', value: shorten(oldMessage.content) },
      { name: 'After', value: shorten(newMessage.content) },
      { name: 'Jump to message', value: `[Open message](${newMessage.url})` },
    ],
  });
});

client.on('guildMemberAdd', async (member) => {
  await sendLog({
    guildId: member.guild.id,
    toggle: 'memberJoin',
    title: 'Member joined',
    color: COLORS.success,
    description: `${member.user.tag} (${member.id}) joined **${member.guild.name}**.`,
  });
});

client.on('guildMemberRemove', async (member) => {
  await sendLog({
    guildId: member.guild.id,
    toggle: 'memberLeave',
    title: 'Member left',
    color: COLORS.warning,
    description: `${member.user?.tag ?? 'A member'} (${member.id}) left **${member.guild.name}**. This event alone cannot tell whether they left or were kicked.`,
  });
});

client.on('guildBanAdd', async (ban) => {
  await sendLog({
    guildId: ban.guild.id,
    toggle: 'ban',
    title: 'Member banned',
    color: COLORS.danger,
    description: `${ban.user.tag} (${ban.user.id}) was banned from **${ban.guild.name}**.`,
    fields: ban.reason ? [{ name: 'Reason', value: shorten(ban.reason, 500) }] : [],
  });
});

client.on('guildBanRemove', async (ban) => {
  await sendLog({
    guildId: ban.guild.id,
    toggle: 'unban',
    title: 'Member unbanned',
    color: COLORS.success,
    description: `${ban.user.tag} (${ban.user.id}) was unbanned from **${ban.guild.name}**.`,
  });
});

client.on('guildMemberUpdate', async (oldMember, newMember) => {
  if (oldMember.nickname !== newMember.nickname) {
    await sendLog({
      guildId: newMember.guild.id,
      toggle: 'nickname',
      title: 'Nickname changed',
      color: COLORS.info,
      description: `<@${newMember.id}> changed their nickname.`,
      fields: [
        { name: 'Before', value: shorten(oldMember.nickname ?? oldMember.user.username, 200), inline: true },
        { name: 'After', value: shorten(newMember.nickname ?? newMember.user.username, 200), inline: true },
      ],
    });
  }

  const oldRoleIds = new Set(oldMember.roles.cache.keys());
  const newRoleIds = new Set(newMember.roles.cache.keys());
  const added = [...newRoleIds].filter((id) => !oldRoleIds.has(id));
  const removed = [...oldRoleIds].filter((id) => !newRoleIds.has(id));

  if (added.length || removed.length) {
    const roleNames = (ids) => ids.map((id) => newMember.guild.roles.cache.get(id)?.name ?? id).join(', ');
    const fields = [];
    if (added.length) fields.push({ name: 'Added roles', value: shorten(roleNames(added), 500) });
    if (removed.length) fields.push({ name: 'Removed roles', value: shorten(roleNames(removed), 500) });

    await sendLog({
      guildId: newMember.guild.id,
      toggle: 'roleChange',
      title: 'Member roles changed',
      color: COLORS.info,
      description: `<@${newMember.id}> had a role change.`,
      fields,
    });
  }
});

client.on('voiceStateUpdate', async (oldState, newState) => {
  const oldChannel = oldState.channel;
  const newChannel = newState.channel;
  const member = newState.member ?? oldState.member;
  const username = member?.user?.tag ?? `User ${newState.id}`;
  const guild = newState.guild ?? oldState.guild;

  if (oldChannel?.id !== newChannel?.id) {
    if (oldChannel && newChannel) {
      await sendLog({
        guildId: guild.id,
        toggle: oldChannel && newChannel ? 'voiceMove' : 'voiceJoinLeave',
        title: 'Member moved voice channels',
        color: COLORS.info,
        description: `${username} moved voice channels in **${guild.name}**.`,
        fields: [
          { name: 'From', value: oldChannel.name, inline: true },
          { name: 'To', value: newChannel.name, inline: true },
        ],
      });
    } else if (newChannel) {
      await sendLog({
        guildId: guild.id,
        toggle: 'voiceJoinLeave',
        title: 'Member joined voice channel',
        color: COLORS.success,
        description: `${username} joined **${newChannel.name}** in **${guild.name}**.`,
      });
    } else if (oldChannel) {
      await sendLog({
        guildId: guild.id,
        toggle: 'voiceJoinLeave',
        title: 'Member left voice channel',
        color: COLORS.warning,
        description: `${username} left **${oldChannel.name}** in **${guild.name}**.`,
      });
    }
  }

  const changes = [];
  const track = (label, before, after) => {
    if (before !== after) changes.push(`${label}: **${before ? 'on' : 'off'}** → **${after ? 'on' : 'off'}**`);
  };
  track('Self mute', oldState.selfMute, newState.selfMute);
  track('Self deaf', oldState.selfDeaf, newState.selfDeaf);
  track('Server mute', oldState.serverMute, newState.serverMute);
  track('Server deaf', oldState.serverDeaf, newState.serverDeaf);
  track('Screen sharing', oldState.streaming, newState.streaming);

  const nonShareChanges = changes.filter(change => !change.startsWith('Screen sharing'));
  const shareChanges = changes.filter(change => change.startsWith('Screen sharing'));
  if (nonShareChanges.length) {
    await sendLog({
      guildId: guild.id,
      toggle: 'voiceMuteDeafen',
      title: 'Voice mute/deafen changed',
      color: COLORS.info,
      description: `${username} in **${guild.name}**:\n${nonShareChanges.join('\n')}`,
    });
  }
  if (shareChanges.length) {
    await sendLog({
      guildId: guild.id,
      toggle: 'screenShare',
      title: 'Screen sharing changed',
      color: COLORS.info,
      description: `${username} in **${guild.name}**:\n${shareChanges.join('\n')}`,
    });
  }
});

client.on('error', (error) => console.error('Discord client error:', error));

client.login(DISCORD_TOKEN).catch((error) => {
  console.error('Could not log in. Check the bot token in your .env file.', error.message);
  process.exit(1);
});
