# Publishing checklist

This project is prepared for future publishing. Before making a repository or dashboard public:

1. Review the Terms of Service and Privacy Policy with the server owner. Update their contact and data handling details so they match the final deployment.
2. Never upload `.env`, `bot-config.json`, Discord bot tokens, or OAuth client secrets. `.gitignore` and `.dockerignore` exclude these local files.
3. In the Discord Developer Portal, configure the exact HTTPS OAuth redirect URL for the chosen host.
4. Add `DISCORD_TOKEN`, `DISCORD_CLIENT_SECRET`, `LOG_CHANNEL_ID`, `DISCORD_REDIRECT_URI`, and `DASHBOARD_PUBLIC_URL` through the host's private environment settings. `DISCORD_CLIENT_ID` should be the application's ID.
5. Set `NODE_ENV=production`. Use persistent storage for `BOT_CONFIG_PATH` so each server's channel, moderator role, and logging switches survive redeploys.
6. Verify the host supports an always-on Node.js process, HTTPS, and outbound Discord Gateway connections. A static website host cannot run this bot.
7. Only share the public URL after confirming OAuth sign-in works and the dashboard controls are limited to the intended server managers.

The dashboard defaults to listening on `127.0.0.1` locally. In production it binds to the host interface, requires HTTPS URLs, and uses secure session cookies.
