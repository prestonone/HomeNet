# HomeNet: a Wi-Fi captive portal

A self-hosted sign-in page for home and small-office Wi-Fi. Built with Node.js, Express and SQLite. It needs no cloud service and no internet connection of its own.

## Features

- Sign-in page that follows the time of day and works in phone captive-portal sheets
- Fonts and icons served locally, because guests have no internet before signing in
- Accounts with per-person device and time limits
- Printable guest passes, whose clock starts on first use
- Owner dashboard: who's online, disconnect, block, recent sign-ins
- Each person can name and remove their own devices
- Network name, welcome line, house rules and color are all editable in Settings
- Automatic pop-up on iPhone, Android, Windows and Firefox, plus the RFC 8908 captive portal API

## Two ways to run it

| | Preview | Real gateway |
| --- | --- | --- |
| Runs on | Any computer with Docker | A Linux machine that routes your Wi-Fi |
| Sign-in, passes, dashboard | Yes | Yes |
| Actually blocks internet until sign-in | **No** | **Yes** |

A portal can only control internet access if guests' traffic passes through it. On a Mac or a normal PC, use Preview mode to try it and set it up.

### Preview with Docker

```bash
cp .env.example .env
./run-portal.sh
```

Open `http://localhost`. To use another port: `HTTP_PORT=8080 ./run-portal.sh`.

On a brand-new install, the first visit creates the owner account. Do that before anyone else can reach the portal. If you're upgrading and still have the old `admin` / `admin123` login, you'll be asked to replace that password when you sign in.

### Real gateway on Linux

You need a Linux machine (a Raspberry Pi 4 or 5 works well) with two network interfaces, already acting as the router for the guest network. That means it has an access point or LAN interface, and runs DHCP and DNS for it (`dnsmasq`, or a NetworkManager hotspot). It also needs Node.js 20 or newer, `nftables`, and build tools (`build-essential python3`).

```bash
# lan interface, internet interface, the portal's address on the lan
sudo gateway/install.sh wlan0 eth0 192.168.50.1
```

This installs the firewall rules, turns on IP forwarding, and starts HomeNet as a `homenet` systemd service on port 80. Don't run Docker on the same machine: its default forwarding policy interferes with routing.

Devices that haven't signed in can only reach the portal and DNS. When someone signs in, their address is added to the firewall's allow-list. It's removed when they sign out, run out of time, get blocked or are disconnected.

**Know the limits.** A determined user can copy a signed-in device's IP and MAC address, as with any captive portal. Keep your Wi-Fi password on (WPA2/WPA3) as well. The portal runs over plain HTTP, so people should only sign in on a network you trust. For visitors, use guest passes so nobody has to share a real password.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `PORT` | Port the app listens on (default 3000) |
| `DB_PATH` | SQLite file location |
| `SESSION_SECRET` | Optional; generated and stored automatically if unset |
| `TRUST_PROXY` | Number of reverse proxies in front (Docker sets this to 1) |
| `GATEWAY_MODE` | `nftables` to control the firewall; off by default |
| `PORTAL_URL` | Where other sites redirect to on a gateway, such as `http://192.168.50.1/` |
| `COOKIE_SECURE` | `true` if you serve the portal over HTTPS |
| `HTTP_PORT` | Docker host port (default 80) |

## Project layout

```text
app/server.js        routes, sign-in flow, captive detection
app/lib/db.js        schema, upgrades, settings
app/lib/gateway.js   firewall allow-list and MAC lookup
app/views, public/   pages, styles, scripts, local fonts
gateway/             firewall rules and Linux installer
nginx/nginx.conf     reverse proxy for Docker preview
database/            your data (not committed)
```

## License

MIT. Built by [Idongesit Preston](https://github.com/prestonone). Fraunces and Manrope fonts are under the SIL Open Font License (see `app/public/fonts`).
