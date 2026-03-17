# 📡 HomeNet — WiFi Captive Portal

A self-hosted captive portal for home and small office WiFi networks.
Built with Node.js, Express, SQLite, Nginx and Docker.

---

## Screenshots

> Coming soon

---

## Features

- Admin-assigned user accounts — no self registration
- Multi-device support with configurable device limits per user
- Block and unblock users instantly from the admin dashboard
- Session time limits — set how long each user can stay online
- Real-time admin dashboard with usage statistics
- Device tracking — see every device connected per user
- Clean modern UI with dark theme

---

## Tech Stack

| Layer | Technology |
|---|---|
| Backend | Node.js, Express |
| Database | SQLite via better-sqlite3 |
| Web server | Nginx reverse proxy |
| Containers | Docker & Docker Compose |
| Frontend | HTML, CSS, JavaScript |

---

## Getting Started

### Requirements

- Docker Desktop
- Git

### Installation
```bash
# 1. Clone the repository
git clone https://github.com/prestonone/captive-portal.git
cd captive-portal

# 2. Create your environment file
cp .env.example .env

# 3. Start all services
docker-compose up --build
```

Open `http://localhost` in your browser.

### Default admin login

| Field | Value |
|---|---|
| Username | admin |
| Password | admin123 |

> ⚠️ Change the default password immediately after first login.

---

## Project Structure
```
captive-portal/
├── app/
│   ├── server.js         # Express server — routes and database logic
│   ├── package.json      # Dependencies
│   ├── Dockerfile        # Container build instructions
│   ├── views/            # HTML pages (login, dashboard, admin)
│   └── public/           # Shared CSS and favicon
├── nginx/
│   └── nginx.conf        # Reverse proxy configuration
├── database/             # SQLite database (gitignored)
├── .env.example          # Environment variable template
└── docker-compose.yml    # Orchestrates all services
```

---

## How It Works

When a device connects to the WiFi:

1. The router forwards all HTTP traffic to the portal server via iptables
2. Nginx receives the request and passes it to the Node.js app
3. The app checks if the device has an active session
4. If not — it redirects to the login page
5. User logs in — session is created and device is registered
6. Traffic is allowed through until the session expires or the user is blocked

---

## Roadmap

- [ ] MAC address detection for device identification
- [ ] Bandwidth throttling per user
- [ ] Guest voucher codes with expiry
- [ ] Data usage quota per user
- [ ] Email or SMS notifications when users are blocked
- [ ] Deploy guide for Ubuntu Server
- [ ] HTTPS support with Let's Encrypt

---

## Environment Variables

Copy `.env.example` to `.env` and fill in your values:

| Variable | Description |
|---|---|
| `NODE_ENV` | `development` or `production` |
| `PORT` | Port the app runs on (default 3000) |
| `DB_PATH` | Path to SQLite database file |
| `SESSION_SECRET` | Long random string for session encryption |

---

## License

MIT — free to use, modify and distribute.

---

Built by [Idongesit Preston](https://github.com/prestonone)