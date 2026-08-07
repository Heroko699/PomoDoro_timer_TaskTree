# Phone companion

Pomodoro Widget can expose a small read-only browser companion over the local
network. It is served by the desktop app, so there is no separate mobile build
or account to create.

## Connect

1. Open the desktop app and go to **Settings → Phone sync**.
2. Turn on **Enable local bridge**.
3. Open the displayed **Phone** URL on a phone connected to the same private
   Wi-Fi network.
4. Enter the pairing token shown by the desktop app and choose **Connect timer**.
5. If useful, use the browser's install or home-screen command to keep the
   companion one tap away.

The companion is read-only. It follows the desktop timer from its absolute end
timestamp and refreshes through the local bridge, so it does not accumulate
polling drift.

## Local protocol

The bridge listens on port `49321` by default and exposes:

- `GET /v1/health` — an unauthenticated capability check.
- `GET /v1/snapshot` — the current timer state with
  `Authorization: Bearer <token>`.
- `GET /v1/events?token=<token>` — an authenticated Server-Sent Events stream.
- `GET /mobile/` — the installable browser companion.

The pairing token is generated locally and persisted with the desktop data. The
bridge is disabled by default and is intended for a trusted private network.

## Troubleshooting

- If no address appears, confirm the phone and PC are on the same private Wi-Fi
  and that Windows Firewall allows the app on that network.
- If the port is occupied, change **Sync port** in Settings and use the new URL.
- If the token was copied incorrectly, use **Copy pairing details** and reconnect.
- The bridge stops when **Enable local bridge** is turned off or the desktop app
  exits.
