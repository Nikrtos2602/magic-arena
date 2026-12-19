# Magic Arena — online lobby starter

This version adds real-time private rooms (up to 6 players) using Cloudflare Workers and Durable Objects.

## Project structure

- `public/index.html` — browser client
- `src/index.js` — Worker API and Durable Object room
- `wrangler.jsonc` — Worker, static assets and Durable Object configuration
- `package.json` — Wrangler scripts

## Important deployment note

The existing `workers.dev` deployment is not automatically upgraded just by replacing `index.html`. The project must be deployed as a Worker with the Durable Object binding and the first migration.

Recommended GitHub-connected deployment:
1. Put these files at the root of the `magic-arena` GitHub repository, keeping the folders exactly as shown.
2. In Cloudflare, open the existing `magic-arena` Worker and its Git integration/build settings.
3. Set the build command to `npm install` (or `npm ci` if a lockfile is committed) and the deploy command to `npm run deploy`.
4. Ensure the build/deploy environment is authorized to deploy Workers and Durable Object migrations.
5. Trigger a deployment. Cloudflare may ask to apply the `v1` Durable Object migration; confirm it.
6. Open the deployed `workers.dev` address and test in two different browser sessions/devices.

If the current Cloudflare Git integration is configured as a Pages static-site project rather than a Worker project, it will need to be switched to a Workers deployment. Durable Objects cannot be enabled by uploading only static files.

## Current scope

- Create a private room with a six-character code.
- Join by code or invitation URL.
- Up to six connected players.
- Live player list and ready state.
- Disconnect removes the player from the lobby.

This is only the online lobby foundation. It does not yet implement the card game, turn rules, matchmaking, bots, reconnect grace periods, or production abuse protections.
