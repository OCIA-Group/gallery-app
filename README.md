# DM Gallery

A private, login-only web gallery for images, audio, PDFs, documents and other files. Files
live in a folder tree on the server. Member profiles, tags, descriptions, ratings, favorites
and settings are stored in a local JSON database.

**The gallery is not available without a login.** Unauthenticated visitors can only reach the
sign-in/setup page and its assets. Every gallery page, file, thumbnail, upload endpoint and API
route requires an authenticated session.

- **Tags, descriptions and ratings** are shared by all members.
- **Favorites are private to each member.**
- **Members** can browse, upload, move, tag and rate across the whole library.
- **Administrators** can additionally manage member profiles, download metadata backups,
  remove missing-file entries, delete files and folders, move folders, and clear the thumbnail
  cache.
- **Home** opens on the library root: top-level folder tiles plus any files stored there.
  Searching from Home searches the whole library.
- The gallery grid can show **3 to 8 columns**, remembered per browser.
- Tag suggestions are ordered by **most recently used**.
- **PDF cards show a thumbnail of the PDF's first page**, rendered by the server and cached
  like image thumbnails.

---

## Contents

1. [Requirements](#1-requirements)
2. [Local installation](#2-local-installation)
3. [Create the first administrator](#3-create-the-first-administrator)
4. [Member profiles and roles](#4-member-profiles-and-roles)
5. [Where files and data live](#5-where-files-and-data-live)
6. [Remote deployment](#6-remote-deployment)
- [Docker deployment](#docker-deployment)
7. [Run as a service](#7-run-as-a-service)
8. [HTTPS reverse proxy](#8-https-reverse-proxy)
9. [Admin lockout and recovery](#9-admin-lockout-and-recovery)
10. [Backups and restore](#10-backups-and-restore)
11. [Updating the app](#11-updating-the-app)
12. [Security checklist](#12-security-checklist)
13. [Operating notes](#13-operating-notes)
14. [Folders, formats and shortcuts](#14-folders-formats-and-shortcuts)
15. [Troubleshooting](#15-troubleshooting)
16. [Limitations](#16-limitations)

---

## 1. Requirements

- **Node.js 18.17 or newer.** Node 20 LTS or newer is recommended.
- **`sharp`** is installed with the app. It has platform-specific binaries, so dependencies must
  be installed on the machine/OS where the app runs. Do not copy `node_modules` from Windows to
  Linux (or vice versa).
- **PDF thumbnails** use `pdfjs-dist` plus the prebuilt `@napi-rs/canvas` package. Both are
  installed with the app; no system Cairo/Pango libraries are required. PDF thumbnails need
  Node 18.17 or newer and the same platform-specific install rules as `sharp`.
- A writable **library folder** containing your media.
- A writable **`gallery-app/data`** directory for metadata and thumbnails.
- A modern browser.
- For remote access: HTTPS via a reverse proxy, or a VPN such as Tailscale/WireGuard. Node
  serves plain HTTP internally; it does not terminate TLS itself.
- Disk space for thumbnails (a small fraction of image size) and metadata.

The app is single-library, single-server. It does not require a database server.

---

## 2. Local installation

### Windows: quick start

1. Double-click **`Start Gallery.bat`** in the folder above `gallery-app`.
2. Open **http://127.0.0.1:4173**.
3. On first run, create the first administrator (see section 3).
4. Put files in any subfolder of the gallery root, or use **Add files** / drag and drop.

The first launch installs dependencies automatically. Later launches start immediately and
reuse the same data.

### Terminal

```bat
cd gallery-app
npm install
npm start
```

```bash
cd gallery-app
npm ci
npm start
```

Defaults:

| Setting | Default |
| --- | --- |
| Library root | the folder containing `gallery-app` |
| Address | `127.0.0.1` |
| Port | `4173` |
| Metadata/data | `gallery-app/data/` |
| Data override | `GALLERY_DATA_DIR` |

If the port is occupied by another program, the server tries the next port and prints the
actual URL. If another DM Gallery instance is already running, a second launch opens the
existing instance instead of starting a duplicate.

### Custom library root or port

```powershell
cd gallery-app
$env:GALLERY_ROOT = "D:\Pictures"
$env:GALLERY_DATA_DIR = "D:\GalleryAppData"
$env:PORT = "4300"
node server.js
```

```bash
cd gallery-app
GALLERY_ROOT=/srv/gallery GALLERY_DATA_DIR=/srv/gallery-data PORT=4300 node server.js
```

`GALLERY_ROOT` must exist before startup. By default the app stores its metadata in
`gallery-app/data`; set `GALLERY_DATA_DIR` to move the database, thumbnails and backups
elsewhere (the Docker image uses `/data/app`). The data directory is created automatically.

### Local always-on service

`Start Gallery.bat` is intended for interactive use. For a Windows machine that should keep the
gallery running, use **NSSM**, **WinSW**, or Task Scheduler. Example with NSSM:

```bat
nssm install DMGallery "C:\Program Files\nodejs\node.exe" "server.js"
nssm set DMGallery AppDirectory "C:\Services\dm-gallery\gallery-app"
nssm set DMGallery AppEnvironmentExtra GALLERY_ROOT=D:\Gallery HOST=127.0.0.1 PORT=4173
nssm start DMGallery
```

For anything beyond personal local use, deploy outside OneDrive/Dropbox/Google Drive-synced
folders so sync conflicts cannot corrupt `data.json` or partial uploads.

---

## 3. Create the first administrator

The database starts with **zero members**, so the app shows the first-run setup form at
`/login` instead of the gallery.

### Local default

With the default `HOST=127.0.0.1`, open:

```
http://127.0.0.1:4173/login
```

Choose **Create your admin profile**, enter:

- an administrator name (1–40 characters)
- a password of at least 8 characters (longer is strongly recommended)

You are signed in automatically after setup. Create a second admin as a safety net.

### Remote binding (`HOST=0.0.0.0`)

For safety, setup is **locked** for a server bound to a non-loopback interface unless a setup
token is configured. Pick one of these methods.

#### Option A — setup token

Start the server with a temporary token:

```bash
GALLERY_SETUP_TOKEN='a-long-random-url-safe-token' HOST=0.0.0.0 PORT=4173 npm start
```

Open `/login`, choose **Create your admin profile**, and enter the token. After the first
administrator exists, setup is permanently closed and the token is no longer used. Remove
`GALLERY_SETUP_TOKEN` from the service environment after setup, then restart.

#### Option B — bootstrap the admin from environment variables

On a database with no users:

```bash
GALLERY_ADMIN_NAME='Admin' \
GALLERY_ADMIN_PASSWORD='a-long-random-password' \
HOST=0.0.0.0 PORT=4173 npm start
```

The app creates the administrator at startup. This only runs when **there are no users at all**.
It is not a password-reset mechanism for an existing database. Remove the password from the
environment after the first successful start.

#### Reverse proxy with `HOST=127.0.0.1`

If the proxy runs on the same machine, the app sees loopback requests. Setup may therefore be
reachable through the proxy before the first admin exists. Set `GALLERY_SETUP_TOKEN` for the
first start, finish setup, then remove it. Do not expose a brand-new instance publicly before
doing this.

### Password rules

- Minimum 8 characters. A long random password is recommended.
- Passwords are case-sensitive.
- Names are case-insensitive for login and must be unique.
- There is no email address, password-reset email, 2FA, or self-service signup.

### If setup says "Setup is locked"

This usually means the server is bound beyond loopback and no setup token/admin bootstrap was
provided. Restart with `GALLERY_SETUP_TOKEN`, or restart with `GALLERY_ADMIN_NAME` and
`GALLERY_ADMIN_PASSWORD` while the database has no users.

---

## 4. Member profiles and roles

Administrators create every profile manually. There is no public registration.

### Roles

**Member**
- sign in
- browse and download the entire library
- upload, create folders and move files
- create/apply global tags and edit descriptions/ratings
- manage only their own private favorites

**Administrator**
- everything a member can do
- create, rename, promote/demote and delete member profiles
- reset member passwords
- delete library folders, including non-empty folders after an explicit confirmation
- download the sanitized metadata backup
- remove missing-file database entries and clear the thumbnail cache

### Manage members

Open the account strip at the bottom of the sidebar → **Manage members**, or
**Settings → Manage members** as an administrator.

You can:
- create a member, choose role, set an initial password
- rename a member
- change member/admin role
- set a new password (leave the password field blank to keep it)
- delete a profile (removes that member's private favorites)

Safeguards:
- the last administrator cannot be demoted or deleted
- you cannot delete your own profile
- changing a password invalidates that member's existing sessions
- changing your own password refreshes your current session
- deleting a member invalidates their sessions and removes their favorites

### Per-user favorites

The star/favorite action and the **Favorites** view are private to the signed-in profile.
One member's favorites do not appear in another member's counts, filters, or lightbox.

Tags, descriptions and ratings remain global: a tag or rating added by one member is visible to
all members.

### Forgotten member password

Any administrator can reset it from **Manage members**.

If only one administrator exists and that administrator forgot their password, use the
lockout procedure in section 9.

---

## 5. Where files and data live

### Media

- By default: the folder that contains `gallery-app`.
- Override with `GALLERY_ROOT`.
- All non-hidden subfolders are scanned recursively.
- `gallery-app` itself is skipped.
- The app treats the media tree as the source of truth. It moves/renames files only when you use
  the Move/folder features. Files are deleted only when an administrator explicitly deletes a
  file, or deletes a folder and confirms deletion of its contents.

### Application data

By default inside `gallery-app/data/`. Override the location with `GALLERY_DATA_DIR`
(the Docker setup uses `/data/app`):

| Path | Contents |
| --- | --- |
| `data.json` | Members, password hashes, private favorites, tags, descriptions, ratings, indexed file metadata (including SHA-256 content hashes), folder list, session-signing secret |
| `thumbs/` | Generated WebP thumbnails; safe to delete, they regenerate |
| `uploads/` | Temporary partial uploads; cleaned automatically after 24 hours and cleared at startup |
| `backups/` | Automatic full `data.json` backups, last 14 kept |

Security notes:

- `data.json` contains password hashes and the session-signing secret. Treat it as sensitive.
- `data/backups/` contains full copies including password hashes.
- The admin **Download backup** action is sanitized: it excludes password hashes and the
  session secret. It is a metadata export, not a complete authentication backup.
- The media files themselves are not copied into `data`.

---

## 6. Remote deployment

This section assumes a Linux server. Windows Server works too; use equivalent paths and
PowerShell environment variables.

### 6.1 Prepare directories and user

Example layout:

```
/opt/dm-gallery/gallery-app       application code + data
/srv/gallery                      media library
```

Create a dedicated account and permissions:

```bash
sudo useradd --system --home /opt/dm-gallery --shell /usr/sbin/nologin gallery
sudo mkdir -p /opt/dm-gallery /srv/gallery
sudo chown -R gallery:gallery /opt/dm-gallery /srv/gallery
sudo chmod 750 /srv/gallery
```

Copy the application (excluding local `node_modules`) to `/opt/dm-gallery/gallery-app`. Leave
`gallery-app/data` in place; it belongs to the server.

### 6.2 Install Node and dependencies

Install Node.js 20 LTS or newer on the server. Then:

```bash
cd /opt/dm-gallery/gallery-app
sudo -u gallery npm ci --omit=dev
```

`sharp` must be installed on this OS/architecture. Do not copy `node_modules` from another
platform.

### 6.3 Create an environment file

Create `/etc/dm-gallery.env` (mode `600`, owned by root or the service account):

```bash
GALLERY_ROOT=/srv/gallery
HOST=127.0.0.1
PORT=4173
# Optional alternative data location. If you set this, also add the directory
# to systemd ReadWritePaths below and chown it to the service user.
# GALLERY_DATA_DIR=/srv/gallery-data

# Only for the first start, while no admin exists. Remove after setup:
# GALLERY_SETUP_TOKEN=a-long-random-url-safe-token

# Alternative to the setup token: create the first admin automatically.
# Only used when the database has no users:
# GALLERY_ADMIN_NAME=Admin
# GALLERY_ADMIN_PASSWORD=a-long-random-password
```

```bash
sudo chmod 600 /etc/dm-gallery.env
```

`HOST=127.0.0.1` is intended for a reverse proxy on the same machine. Only use
`HOST=0.0.0.0` if you understand the exposure and have firewall/proxy controls in place.

### 6.4 First test run

```bash
cd /opt/dm-gallery/gallery-app
sudo -u gallery env \
  GALLERY_ROOT=/srv/gallery \
  HOST=127.0.0.1 \
  PORT=4173 \
  GALLERY_SETUP_TOKEN='a-long-random-url-safe-token' \
  node server.js
```

For the permanent service use systemd `EnvironmentFile=` as shown in section 7 instead of
putting secrets on the command line.

Check from the server:

```bash
curl -I http://127.0.0.1:4173/login
```

You should get HTTP 200. The root URL should redirect to `/login`, and `/api/state` should
return 401 without a session.

### 6.5 Create the first remote admin

- With `GALLERY_SETUP_TOKEN` set: visit `/login`, create the admin, enter the token, then remove
  the token from the env file and restart.
- With `GALLERY_ADMIN_NAME`/`GALLERY_ADMIN_PASSWORD`: the first admin already exists; visit
  `/login` and sign in. Remove the password from the env file after the first start.
- With a same-host reverse proxy and no token: finish setup immediately before exposing the
  server publicly. Better: use a token anyway.

Create a second administrator before relying on the server.

### 6.6 Firewall

Recommended when using a reverse proxy on the same host:
- expose only 80/443 publicly
- keep 4173 bound to `127.0.0.1`
- do not open the app port directly to the internet

If binding directly to `0.0.0.0`, restrict 4173 with a firewall/VPN; remember the app itself is
HTTP, not HTTPS.

### 6.7 Ports

The app picks the next free port if the configured port is busy. For a service + reverse proxy,
use a fixed, free port and point the proxy at it. The server prints the actual URL at startup.

---

## Docker deployment

The repository includes:

- `Dockerfile`
- `docker-entrypoint.sh`
- `docker-compose.yml`
- `.env.example`
- `.dockerignore`

For step-by-step **Portainer** instructions, see [`PORTAINER.md`](PORTAINER.md).

The container stores **everything persistent** under one host folder named `data`:

```
DM Gallery/
  data/                    <-- the only persistent host storage
    app/                   <-- data.json, thumbs/, backups/
    library/               <-- your images, audio, PDFs, documents, folders
  gallery-app/
    docker-compose.yml
    Dockerfile
    ...
```

The Compose file bind-mounts `../data` (relative to `gallery-app`) to `/data` in the
container. If you move the Compose file, adjust that path.

### Quick start

Stop any non-Docker DM Gallery instance that is using host port 4173 first, or change the
Compose port mapping. From `gallery-app`:

```bash
cp .env.example .env
```

Edit `.env` and set a long random `GALLERY_SETUP_TOKEN` for the first start (or use the
`GALLERY_ADMIN_NAME`/`GALLERY_ADMIN_PASSWORD` bootstrap instead). Then:

```bash
docker compose up -d --build
docker compose logs -f
```

Windows PowerShell:

```powershell
Copy-Item .env.example .env
notepad .env
docker compose up -d --build
docker compose logs -f
```

Wait for the container to become healthy, then open:

```
http://localhost:4173/login
```

Create the first admin with the setup token from `.env` (or sign in if you used the admin
bootstrap). The default port mapping is loopback-only:

```yaml
ports:
  - "127.0.0.1:4173:4173"
```

For direct LAN access, change it to `"4173:4173"` and restrict the port with a firewall. For
public access, keep loopback and use Caddy/Nginx on the host.

After the first administrator exists, remove `GALLERY_SETUP_TOKEN` from `.env` and recreate:

```bash
docker compose up -d
```

### Why the setup token is required in Docker

Inside the container the app must listen on `0.0.0.0` for Docker's published port to work. The
app treats that as a non-loopback binding, so first-run setup is locked unless you provide:

- `GALLERY_SETUP_TOKEN` in `.env`, entered on the setup page, or
- `GALLERY_ADMIN_NAME` + `GALLERY_ADMIN_PASSWORD` in `.env` to create the first admin
  automatically.

If the setup page says **Setup is locked**, set one of those and run `docker compose up -d`.

Generate a token on Linux:

```bash
openssl rand -base64 32
```

Windows PowerShell:

```powershell
[Convert]::ToBase64String((New-Object Security.Cryptography.RNGCryptoServiceProvider).GetBytes(32))
```

### Where to put media

Copy your files into:

```
data/library/
```

Subfolders are scanned recursively. For example:

```
data/library/character-art/
data/library/maps/
data/library/sourcebooks/
data/library/supplements/
```

Do not put media in `data/app`; that directory belongs to the database, thumbnails and backups.

### Migrating an existing non-Docker installation

1. Stop the existing app.
2. Create the Docker data folders.
3. Copy the existing library tree into `data/library` **preserving relative paths**.
4. Copy the old `gallery-app/data` contents into `data/app`.

Windows example, from `gallery-app`:

```powershell
New-Item -ItemType Directory -Force ..\data\app, ..\data\library
Copy-Item -Recurse ..\collection ..\data\library\
Copy-Item -Recurse .\data\* ..\data\app\
```

On Linux:

```bash
mkdir -p ../data/app ../data/library
cp -a /old/library/. ../data/library/
cp -a ./data/. ../data/app/
```

Preserve folder structure so the paths stored in `data.json` still resolve. For example,
`collection/maps/foo.png` must remain `collection/maps/foo.png` under the new library root.
If you move files to different relative paths, they will be treated as new files and existing
tags will not follow them.

Do not copy `node_modules`; the container installs its own platform-specific dependencies.

### Docker commands

```bash
docker compose ps                 # status / health
docker compose logs -f            # logs
docker compose restart            # restart
docker compose down               # stop and remove the container
docker compose up -d --build      # rebuild after updating code
docker compose exec gallery sh    # shell inside the running container
```

Data is not removed by `docker compose down` because it lives in the host `data/` folder.

### Admin password reset in Docker

Stop the app container, run the utility against the same data volume, then start it again:

```bash
docker compose stop gallery
docker compose run --rm \
  -e GALLERY_NEW_PASSWORD='a-new-long-password' \
  gallery node reset-password.mjs 'Admin Name'
docker compose start gallery
```

The Compose environment provides `GALLERY_DATA_DIR=/data/app`, so the utility reads the same
database. Do not run it concurrently with the live server.

### Backups in Docker

The admin Settings page can download a sanitized metadata export. Full automatic backups are
inside the host folder:

```
data/app/backups/
```

Back up the entire `data/` folder (media + metadata) with your normal backup tool. The automatic
`data/app/backups` copies include password hashes and the session-signing secret.

### Running as non-root

The container runs as root by default so bind-mounted folders are writable immediately. On
Linux, root-created files may be inconvenient. To use UID/GID 1000 (the `node` user):

```bash
sudo chown -R 1000:1000 ../data
```

Then uncomment the `user: "1000:1000"` line in `docker-compose.yml` and recreate the container:

```bash
docker compose up -d
```

The entrypoint still needs the mounted folders to be writable by that UID.

### Docker file-watching note

File watching across bind mounts can be unreliable on Docker Desktop (especially Windows/macOS)
and some network filesystems. If new files added to `data/library` do not appear automatically,
click **Rescan** in the sidebar or restart the container. Linux bind mounts normally work.

### Reverse proxy in front of Docker

Keep the Compose port bound to `127.0.0.1` and point your existing Caddy/Nginx TLS site at it:

```caddy
gallery.example.com {
    reverse_proxy 127.0.0.1:4173
}
```

The same proxy notes from section 8 apply: HTTPS, `X-Forwarded-Proto`,
`client_max_body_size` for uploads, range requests, and streaming.

---

## 7. Run as a service

### systemd (Linux)

Create `/etc/systemd/system/dm-gallery.service`:

```ini
[Unit]
Description=DM Gallery
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=gallery
Group=gallery
WorkingDirectory=/opt/dm-gallery/gallery-app
EnvironmentFile=/etc/dm-gallery.env
ExecStart=/usr/bin/node server.js
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/opt/dm-gallery/gallery-app/data /srv/gallery

[Install]
WantedBy=multi-user.target
```

Adjust paths and the Node binary (`which node`). Then:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now dm-gallery
sudo systemctl status dm-gallery
sudo journalctl -u dm-gallery -f
```

The service account needs:
- read/write on the media root (uploads and moves)
- read/write on `gallery-app/data`

If the data directory is not writable, the session secret may change on restart and all users
will be signed out. Check permissions.

### Windows service

Use NSSM/WinSW or Task Scheduler with “Run whether user is logged on or not”. Do not use
`Start Gallery.bat` as a production service wrapper. Set the working directory to
`gallery-app`, and supply environment variables through the service manager.

---

## 8. HTTPS reverse proxy

Do not expose the Node process directly to the internet. It speaks plain HTTP. Use TLS at the
proxy and keep the app on loopback.

### Caddy

```caddy
gallery.example.com {
    encode zstd gzip
    reverse_proxy 127.0.0.1:4173
}
```

Caddy obtains/renews TLS automatically and forwards `X-Forwarded-Proto`, which the app uses to
mark the session cookie `Secure`.

### Nginx

```nginx
server {
    listen 80;
    server_name gallery.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name gallery.example.com;

    ssl_certificate     /etc/letsencrypt/live/gallery.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/gallery.example.com/privkey.pem;

    # Uploads can be large; the app accepts up to 8 GiB per file.
    client_max_body_size 8g;

    location / {
        proxy_pass http://127.0.0.1:4173;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Real-IP $remote_addr;

        # Stream large files/PDFs/uploads instead of buffering them all.
        proxy_buffering off;
        proxy_request_buffering off;

        # Large uploads/downloads may take longer than the default timeout.
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
```

Keep the app bound to `127.0.0.1` when using this layout. Only expose 80/443.

### URL path

Serve the app at a hostname or subdomain root:

- good: `https://gallery.example.com/`
- not supported without path rewriting: `https://example.com/gallery/`

The app uses absolute asset/API paths.

### Range requests

Audio, video and PDF streaming uses HTTP range requests. Normal modern reverse proxies pass
these through. Do not enable response caching for authenticated content.

### Proxy authentication

The app has its own member login. You do not need Basic Auth at the proxy. If you add an
additional proxy login, be aware users may see two prompts. A VPN/allowlist can be layered in
front without changing the app.

---

## 9. Admin lockout and recovery

The app intentionally has no public password reset and no email recovery. The server operator
has filesystem-level recovery tools.

### Another administrator exists

Sign in as any other administrator:

1. Account strip → **Manage members**
2. Edit the locked-out admin
3. Set a new password (leave blank to keep the old one)
4. Communicate the new password securely

Alternatively, an admin can promote another member to Administrator.

### The only administrator forgot the password

Stop the app first. The reset utility changes `data.json`; running it while the service is up
risks the running process overwriting the change.

```bash
# from gallery-app/
sudo systemctl stop dm-gallery
sudo -u gallery env GALLERY_NEW_PASSWORD='a-new-long-password' \
  node reset-password.mjs 'Admin Name'
sudo systemctl start dm-gallery
```

Windows PowerShell:

```powershell
Stop-Service DMGallery
cd C:\Services\dm-gallery\gallery-app
$env:GALLERY_NEW_PASSWORD = "a-new-long-password"
node reset-password.mjs "Admin Name"
Remove-Item Env:GALLERY_NEW_PASSWORD
Start-Service DMGallery
```

The utility:
- works for any existing member profile
- hashes the new password
- increments the member's session version, invalidating old sessions
- does not change the member's name or admin role
- honors `GALLERY_DATA_DIR` if you use a custom data location

With Docker, use the `docker compose run` example in the Docker section instead.

Sign in with the new password. Then reset/rotate any other exposed credentials.

### I don't remember the admin name

List profile names and roles without printing password hashes:

```bash
cd gallery-app
node -e "const d=require('./data/data.json'); for (const u of d.users) console.log(u.name + '  ' + (u.isAdmin ? 'admin' : 'member'))"
```

Use the exact name with `reset-password.mjs`.

### Setup is locked before the first admin exists

This happens when the server binds to a non-loopback interface and no setup token is present.
Restart with:

```bash
GALLERY_SETUP_TOKEN='new-token' HOST=0.0.0.0 npm start
```

or create the first admin through `GALLERY_ADMIN_NAME` + `GALLERY_ADMIN_PASSWORD` while the
database has zero users. Then remove the temporary environment variables.

### No users exist anymore

If `data.json` has no users (for example after a deliberate reset), restart and use the setup
page locally, or use the setup token/admin environment bootstrap on a remote server.

### Users exist but no administrator exists

Normal UI operations prevent this. If it happens through manual data editing or corruption:

1. Stop the app.
2. Restore a `data.json` backup from before the corruption, or
3. Restore a full data backup.
4. Start the app.
5. If you intentionally need to start over, delete `data/data.json` (this deletes profiles,
   tags and favorites) and use setup again. Media files are not deleted.

### I am locked out of the server itself

The app cannot help with OS-level access. Use your hosting provider's console, SSH keys, or
server rescue mode, then use the reset utility or restore a backup.

### Clearing a broken browser session

If login appears to succeed but you bounce back to the login page:

- confirm you are using the HTTPS URL and not an old HTTP/bookmark URL
- confirm cookies are enabled
- clear cookies for the site
- sign in again
- check server logs for 401s/permission errors
- ensure `gallery-app/data` is writable so the session secret can persist

Logout clears the browser's session cookie. Password changes and profile deletion invalidate
sessions server-side.

---

## 10. Backups and restore

### Automatic backups

On startup, if today's backup does not already exist, the app copies `data.json` to
`data/backups/data-YYYY-MM-DD.json`. It keeps the last 14 daily files.

Because this runs at startup, a server that runs for months without restarts will not produce a
new automatic backup each day. Also back up the filesystem with your normal server backup tool.

The automatic backups are **full database copies**, including password hashes and the session
secret. Protect them.

### Admin download backup

As an administrator: **Settings → Download backup**.

This downloads a JSON metadata export without password hashes or the session-signing secret. It
preserves tags, file metadata, favorites and member names/roles, but it is **not** a full
authentication restore. Use the server-side `data/backups` files for a complete restore.

### Full restore

Stop the app, preserve the current file, restore a backup, then start:

```bash
cd /opt/dm-gallery/gallery-app
sudo systemctl stop dm-gallery
sudo -u gallery cp data/data.json data/data.json.before-restore
sudo -u gallery cp data/backups/data-2026-11-28.json data/data.json
sudo systemctl start dm-gallery
```

Windows:

```powershell
Stop-Service DMGallery
cd C:\Services\dm-gallery\gallery-app
Copy-Item data\data.json data\data.json.before-restore
Copy-Item data\backups\data-2026-11-28.json data\data.json
Start-Service DMGallery
```

Thumbnails can stay; stale ones are cleaned up. If you restore a database from a different
session-secret era, all users may need to sign in again.

### Corrupt database

If `data.json` is unreadable at startup, the app moves it to
`data.json.corrupt-<timestamp>` and starts a fresh index. That also removes all members, tags and
favorites from the active database. Restore a backup as above.

### Also back up

- the media library
- `gallery-app/data/` (metadata, thumbnails do not need to be backed up but are convenient)
- your environment/service files (not passwords if stored elsewhere)

Test restores periodically.

---

## 11. Updating the app

1. Stop the service.
2. Back up `gallery-app/data` and the media library.
3. Replace application code **without deleting `data/`**.
4. Install dependencies for the server OS:

```bash
cd /opt/dm-gallery/gallery-app
sudo -u gallery npm ci --omit=dev
```

5. Start the service.
6. Check logs and sign in.
7. Optionally clear the thumbnail cache from Settings if thumbnails look stale.

Node/sharp platform changes require a fresh dependency install. Do not copy
`node_modules` between OSes.

---

## 12. Security checklist

For any exposure beyond your own machine:

- [ ] Use HTTPS (reverse proxy or VPN). Never send passwords over plain public HTTP.
- [ ] Set a strong administrator password; create at least two administrators.
- [ ] Remove `GALLERY_SETUP_TOKEN` and bootstrap admin password env vars after first use.
- [ ] Bind the app to `127.0.0.1` behind a same-host reverse proxy when possible.
- [ ] Firewall the app port; only expose 80/443 (or VPN).
- [ ] Run as a dedicated non-root user.
- [ ] Restrict `gallery-app/data` permissions; it contains hashes and the session secret.
- [ ] Back up `data.json` and media, and protect backups.
- [ ] Keep Node.js and dependencies updated.
- [ ] Understand that every member can see the entire library.
- [ ] Remember there is no built-in login rate limiter; use strong passwords and consider
      proxy-level rate limiting or a VPN.
- [ ] Do not serve the app at a subpath without proxy path rewriting.
- [ ] Keep Nginx `client_max_body_size` large enough for uploads.
- [ ] Confirm the data directory is writable so sessions survive restarts.

---

## 13. Operating notes

### Logs

The server logs to stdout/stderr. Use systemd journal, pm2, NSSM logs, or Docker logs.

### Health check

`GET /login` returns 200 when the server is reachable. `/api/state` intentionally returns 401
without a session. A load balancer can check `/login`.

### Port already in use

The app tries the next port and prints the URL. For a reverse proxy, fix the port or free it;
otherwise the proxy may point at the wrong port.

### Disk usage

- Thumbnails live under `data/thumbs`. This includes generated PDF first-page thumbnails.
- Settings → Clear thumbnail cache (admin) regenerates on demand.
- Metadata grows slowly with file count/tags.
- Media uses the library's own disk usage.

### File watching

Recursive watching depends on the OS/filesystem. Network shares and some sync clients may not
emit reliable events. Use the sidebar rescan button or restart if files do not appear.

### OneDrive/cloud folders

Opening a file for preview may cause a cloud-only file to download when a thumbnail is
generated. For server deployments, prefer local disks or mounted storage with predictable
latency.

---

## 14. Folders, formats and shortcuts

### Browsing

- The app opens on **Home**, which lists top-level folders as tiles and shows files stored
  directly in the library root. Selecting a folder tile filters the gallery to that folder.
- Typing in search while on Home switches to **All files** so results cover the whole library.
  Clearing all filters returns to Home.
- The **columns** selector beside the sort menu sets the gallery grid between **3 and 8
  columns**; the choice is remembered in the browser. Narrow screens automatically cap the
  count so cards stay readable.
- Tag pickers and “recent tags” suggestions list tags by **most recent use** first, then by
  usage count and name. Using a tag on any file or in bulk updates its recency.
- Image and PDF cards load cached WebP thumbnails. PDF thumbnails are rendered from the first
  page on the server and regenerate if the PDF changes; if rendering fails, the card falls back
  to the normal PDF placeholder icon.

### Uploads

- Members and administrators can upload **any file type**. The app does not filter by
  extension; unknown extensions are indexed as **Other** and remain downloadable.
- Uploads are sent in resumable chunks rather than one long request. The client starts at
  2 MiB chunks, grows to 8 MiB when the connection allows it, and backs off to as little as
  256 KiB if a proxy rejects a larger body. A dropped chunk is retried automatically.
- Files are written to `data/uploads` first and moved into the library only after every byte
  has arrived, so a failed upload does not leave a partial file in your media folders.
- Every file is indexed with a **SHA-256 content hash**. An upload is rejected if a
  non-missing file anywhere in the library already has the same hash, even under a different
  name or folder. The error names the existing path.
- Existing libraries are hashed in the background during the first scan after upgrading.
  Files whose size and modification time have not changed keep their existing hash.
- Duplicate prevention applies to uploads through the app. Files copied directly into the
  library folder are still indexed by the scanner; they are not deleted automatically.
- The per-file limit is **8 GiB**. Reverse proxies and CDNs can impose their own smaller
  limits; chunking avoids most default limits, but a WAF rule that blocks a specific extension
  must be changed on the proxy/host.
- Large uploads no longer hit Node’s default five-minute request timeout.
- Upload progress is shown as a percentage in the progress toast.

### Deleting files

- **Administrators** can delete files permanently. Select files and use **Delete** in the
  selection bar, or open a file and use **Delete file** in the lightbox.
- Deletion removes the file from disk, its database record, private favorites and generated
  thumbnails. It cannot be undone; back up the library first.
- Missing-file records can also be deleted this way, which is useful for cleaning up entries
  whose originals were removed outside the app.
- Members do not see delete controls and the API rejects non-admin deletion requests.

### Folder rules

- Library root: `GALLERY_ROOT` or the parent of `gallery-app`.
- Hidden directories (starting with `.`) are skipped.
- `gallery-app` is skipped.
- `Start Gallery.bat`, `Thumbs.db`, `desktop.ini`, `.DS_Store`, and partial-download suffixes
  (`.tmp`, `.part`, `.crdownload`, `.download`) are ignored.
- Unknown extensions are indexed and downloadable.
- Zero-byte files are ignored.
- Disappeared files become **Missing** instead of being deleted from the database.

### Creating, moving and deleting

- Sidebar **+** beside Folders creates a folder under the current/selected parent.
- Select files → **Move** to move them.
- Lightbox → **Move to folder** for a single file.
- New folders can be created inline in the move dialog.
- Tags, descriptions, ratings, private favorites and content hashes survive moves.
- Name conflicts get a numeric suffix (`photo.jpg` → `photo (2).jpg`).
- **Administrators** can right-click a folder row (or long-press it on touch devices) for
  **Open folder**, **Move folder** and **Delete folder** actions. Keyboard users can press the
  context-menu key or Shift+F10 while a folder name is focused.
  - Moving a folder **reparents** it: the folder and everything inside it are moved under the
    chosen destination. File paths and folder metadata are updated in place.
  - A folder cannot be moved into itself or one of its descendants.
  - A destination that already contains a folder with the same name is rejected; folders are
    never merged automatically.
  - Moves across different filesystems are rejected. Move on disk and rescan instead.
- **Administrators** can delete folders from that same context menu:
  - Empty folders are removed directly after a simple confirmation.
  - Non-empty folders require an explicit “delete contents” checkbox and typing the folder
    name to confirm.
  - Content deletion is permanent, includes hidden/unindexed files inside the folder, and
    removes the associated file records, private favorites and thumbnails. Tags remain in the
    tag manager and can be cleaned up there.
  - Move files out first if you want to keep them; there is no recycle bin.
- Folders are not deleted automatically; empty folders remain usable until an administrator
  deletes them.
- Back up the library before bulk folder deletion.

### Supported previews

| Kind | Extensions |
| --- | --- |
| Image | jpg, jpeg, png, gif, webp, avif, bmp, ico, tif, tiff, heic, heif, jxl, svg, raw formats |
| Audio | mp3, wav, ogg, m4a, aac, flac, opus, wma, aiff, midi |
| Video | mp4, m4v, webm, mov, mkv, avi, wmv, mpg, mpeg, 3gp, ogv |
| PDF | pdf |
| Document | doc(x), xls(x), ppt(x), txt, md, csv, json, xml, yaml, log, epub, more |
| Other | anything else |

Browser support determines playback/preview. Unsupported images get a placeholder but can
still be opened/downloaded.

### Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `/` | Focus search |
| `Esc` | Close topmost dialog/lightbox/triage |
| `←` / `→` | Previous/next file (lightbox) |
| `←` / `→` in triage | Skip current file |
| `Ctrl` + `Enter` in triage | Save tags and next |
| `F` | Toggle your favorite |
| `1`–`5` | Set rating |
| `0` | Clear rating |
| `T` | Focus tag input |
| `Enter` on a focused card | Open lightbox |
| `Space` on a focused card | Toggle selection |
| `Ctrl`/`Cmd` + click | Add/remove from selection |
| `Shift` + click | Select range |

---

## 15. Troubleshooting

### "Couldn't reach the gallery server" / connection refused

- Confirm the Node process is running.
- Confirm the port and URL.
- For remote access, check firewall and reverse proxy.
- Check `systemctl status dm-gallery` / logs.

### 401 or redirect loop after login

- Use the exact HTTPS hostname configured in the proxy.
- Ensure cookies are enabled for the site.
- Ensure the proxy forwards `X-Forwarded-Proto: https` so the session cookie is marked Secure.
- Check that `gallery-app/data` is writable; an unwritable directory can prevent the session
  secret from persisting and log everyone out after restart.
- Clear site cookies and retry.
- Ensure the system clock is correct (session expiry is time-based).

### Setup says "Setup is locked"

Use `GALLERY_SETUP_TOKEN` or bootstrap the first admin with
`GALLERY_ADMIN_NAME`/`GALLERY_ADMIN_PASSWORD`. See section 3.

### Forgot admin password

Section 9. Use another admin, or `reset-password.mjs` if you are the only admin.

### 413 Request Entity Too Large

Raise the reverse proxy body limit (Nginx `client_max_body_size`; Caddy default is larger).
The app allows up to 8 GiB per file. Uploads are chunked, so the proxy only needs to accept the
current chunk (initially 2 MiB, backing off to 256 KiB).

### Upload fails instantly with "Failed to fetch"

- The app uploads in chunks. If it fails before any progress appears, the request is usually
  being blocked **before it reaches Node** — a reverse proxy/CDN body limit, a WAF rule, or a
  firewall. Check the server log for `[upload] … started`; if that line never appears, inspect
  the proxy/host.
- Some hosts block specific extensions (for example executables or archives) even though DM
  Gallery accepts every file type. Allow the extension in the host/WAF or store it in a
  permitted archive format.
- If progress starts and then fails, the client automatically retries smaller chunks. Persistent
  failures usually mean a proxy timeout, a connection limit, or an unstable network.
- `GALLERY_ROOT` must be writable by the account running the server, and `data/uploads` must
  have free space for temporary uploads.

### npm install / sharp errors

- Install on the target OS/architecture.
- Use a supported Node LTS.
- Delete `node_modules` and run `npm ci --omit=dev` again.
- Check network/proxy access to the npm registry.

### Upload says the file is a duplicate

The upload's SHA-256 content hash matches an existing file somewhere in the library. The error
message names the existing path. Remove or replace the existing file, or upload different
content. Missing-file records do not block a re-upload.

### Large uploads time out behind Nginx

Increase `client_max_body_size`, `proxy_read_timeout`, `proxy_send_timeout`, and any CDN limits.

### Files don't appear

- Check `GALLERY_ROOT`.
- Click Rescan in the sidebar.
- Confirm the directory is not hidden or named `gallery-app`.
- On network shares/OneDrive, file watching may not fire; use Rescan.
- Check file permissions for the service account.

### Missing files shown after moving the library

Restore the drive/path and rescan. Files that changed size/mtime may be treated as new; tags
can be reassigned.

### Data/thumbnails stale

Settings → Clear thumbnail cache (admin). Thumbnails are keyed by modified time.

### "Port already in use"

Another process owns the port. Free it, change `PORT`, or let the app choose the next port and
update the proxy target.

### I want to reset everything

Stop the app and delete `gallery-app/data/data.json` (and optionally `data/thumbs`,
`data/backups`). This deletes profiles, tags and favorites. Media files are not deleted. The
next start asks for a new first administrator.

---

## 16. Limitations

- Single shared library; no per-file or per-folder permissions.
- No signup, email verification, password-reset email, 2FA, or SSO.
- Members cannot change their own password; an admin must reset it.
- No audit log of member actions.
- No built-in login rate limiting.
- Concurrent edits are last-write-wins.
- There is no recycle bin; administrator-confirmed folder deletion is permanent.
- Videos have no generated poster thumbnails.
- HEIC/RAW previews depend on the installed `sharp`/libvips build.
- Browser support determines PDF/audio/video preview compatibility.
- The app serves HTTP internally; TLS must be handled by a proxy/VPN.
- The automatic daily backup only runs at startup, so use system backups for long-running
  deployments.
