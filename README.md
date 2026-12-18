# Ninja 34 Logs Bot

A per-server Discord activity logging bot with a web dashboard and configurable moderator access.

## Features

- Logs message edits and deletions, member joins and leaves, bans and unbans, nickname and role changes, and voice activity events.
- Configure a separate log channel and event switches for each server.
- Add multiple moderator roles and individual members in the dashboard. The server owner is always listed at the top.
- Let listed moderators start or stop logging and set automatic deletion for new log messages (0 disables automatic deletion).
- Use `/list` to see the owner and moderator entries, or `/dashboard` to open the control panel.
- Records voice and screen-share status changes only. It does not capture voice audio or video.

## Run locally

Use Node.js 20 or newer. Install dependencies with `npm install`, copy `.env.example` to `.env`, then set `DISCORD_TOKEN` and `LOG_CHANNEL_ID`. Keep `.env` private. Start with `npm start` and open `http://localhost:3000` on the same computer.

For dashboard sign-in, configure `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, and the matching `DISCORD_REDIRECT_URI`. The bot needs the Server Members and Message Content intents enabled in Discord. Do not share bot tokens or OAuth client secrets.

## Commands

- `/setup` — set the server log channel and optionally an initial moderator role (Manage Server required).
- `/setmoderatorrole @role` — add a moderator role (Manage Server required).
- `/list` — privately show the server owner and configured moderators.
- `/start` and `/stop` — resume or pause logging (server owner or a listed moderator).
- `/setlogchannel #channel` — change the log channel (Manage Server or a listed moderator).
- `/setlogretention hours` — set automatic deletion for new log entries from 0 to 720 hours.
- `/dashboard`, `/status`, `/ping`, `/help` — open the dashboard, view status, check response time, or list commands.

## Private local data

The bot stores server settings and pending log deletions in `bot-config.json`. The dashboard stores short-lived sign-in sessions in `.dashboard-sessions.json`; sessions expire after six hours and are removed on sign-out. These files, `.env`, and `node_modules` are intentionally excluded from the source package.

For public hosting, use an always-on Node.js host with HTTPS, keep secrets in private environment settings, and set persistent storage for the bot configuration. Review the included Terms of Service and Privacy Policy before deploying or sharing them as final policy pages.
