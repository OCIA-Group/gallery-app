# Deploying DM Gallery with Portainer

This guide is for Portainer managing a **Docker Standalone** environment, which is the usual
setup for a home server or NAS. Docker Swarm has different stack/build limitations and is not
recommended for this app.

The app is already Docker-ready (see `Dockerfile` and `docker-compose.yml`). Portainer only
needs to run the image with one persistent host folder at `/data`.

---

## 1. Choose how Portainer gets the image

Portainer's **Web editor** cannot build a Dockerfile from your local Windows folder. It only
has the Compose text you paste. You need one of these image strategies:

| Strategy | Best for | Notes |
| --- | --- | --- |
| **A. Build and push to a registry** | Most servers/NAS | Most reliable; Portainer pulls an image. |
| **B. Build directly on the Docker host** | You have SSH access to the Docker host | Portainer uses the local image. |
| **C. Portainer Git stack with `build:`** | Source is in Git, Docker Standalone | Portainer may build on deploy; registry is more predictable. |
| **D. Web editor with prebuilt image only** | Using A or B | Do not paste a `build:` stack into the web editor without source. |

**Recommendation:** use **A** (registry) unless the Portainer host already has the source and
Docker CLI access.

---

## 2. Persistent data layout

Choose an absolute path on the Docker host. Examples:

| Host | Path |
| --- | --- |
| Linux server | `/opt/dm-gallery/data` |
| Synology | `/volume1/docker/dm-gallery/data` |
| QNAP | `/share/Container/dm-gallery/data` |
| Unraid | `/mnt/user/appdata/dm-gallery/data` |
| Windows Docker Desktop | `C:/Docker/dm-gallery/data` |

The folder will contain:

```
<your data path>/
  app/        data.json, thumbs/, backups/
  library/    your images, audio, PDFs, folders
```

The container creates `app/` and `library/` at startup. Add media to `library/`, not to `app/`.

If you use Portainer's **agent** to manage a remote Docker host, this path must exist on the
**Docker host**, not on the machine running the Portainer UI.

Avoid relative host paths. In Portainer stacks, relative paths can resolve inside Portainer's
own stack directory and surprise you.

---

## 3. Strategy A — build/push an image (recommended)

Build on any machine with Docker and this project:

```bash
cd gallery-app
docker build -t ghcr.io/YOUR_USER/dm-gallery:1.2.0 .
docker login ghcr.io
docker push ghcr.io/YOUR_USER/dm-gallery:1.2.0
```

Or Docker Hub:

```bash
docker build -t yourdockerhub/dm-gallery:1.2.0 .
docker login
docker push yourdockerhub/dm-gallery:1.2.0
```

Private registry:

1. Portainer → **Registries** → **Add registry**
2. Add the registry URL and credentials/token.
3. In the stack, use the full image path.

Use a version tag (`1.2.0`), not only `latest`, so you can roll back.

**Match the NAS architecture.** A `docker build` on an x86 Windows/Linux machine cannot run on
an ARM NAS. Build on the target host, or push multi-architecture:

```bash
# ARM64 NAS
docker buildx build --platform linux/arm64 \
  -t ghcr.io/YOUR_USER/dm-gallery:1.2.0 --push .

# both common architectures
docker buildx build --platform linux/amd64,linux/arm64 \
  -t ghcr.io/YOUR_USER/dm-gallery:1.2.0 --push .
```

### Strategy B — build on the Docker host

If Portainer manages the same host where you have SSH:

```bash
git clone <your repo> /opt/dm-gallery-src
cd /opt/dm-gallery-src/gallery-app
docker build -t dm-gallery:1.2.0 .
```

Then use `image: dm-gallery:1.2.0` in a Portainer Web editor stack. The host must be the same
Docker engine Portainer uses.

### Strategy C — Portainer Git stack with build

Push this project to a Git repository. In Portainer:

1. **Stacks → Add stack → Git Repository**
2. Choose the repository/branch.
3. Set the **Compose path** to a Portainer-specific Compose file in the repo.
4. Add environment variables.
5. Deploy.

The build context must contain the `Dockerfile`. If the Compose file is at
`gallery-app/docker-compose.portainer.yml`, use `context: .` and it will build from the
`gallery-app` directory.

A Portainer/Git build Compose example:

```yaml
services:
  gallery:
    build:
      context: .
      dockerfile: Dockerfile
    image: dm-gallery:1.2.0
    container_name: dm-gallery
    restart: unless-stopped
    init: true
    ports:
      - "4173:4173"
    environment:
      HOST: 0.0.0.0
      PORT: "4173"
      GALLERY_ROOT: /data/library
      GALLERY_DATA_DIR: /data/app
      GALLERY_SETUP_TOKEN: ${GALLERY_SETUP_TOKEN}
      TZ: UTC
    volumes:
      - /opt/dm-gallery/data:/data
    security_opt:
      - no-new-privileges:true
```

On Docker Swarm, `build:` in stacks is not supported (Portainer uses `docker stack deploy`).
Use Strategy A/B instead.

Do not use the repo's `docker-compose.yml` unchanged in Portainer if it uses the relative
`../data` volume and Portainer cannot resolve it to the host path you want. Replace it with an
absolute path.

---

## 4. Stack A — first test with a host port

Start here if you do not have a reverse proxy yet.

```yaml
services:
  gallery:
    image: ghcr.io/YOUR_USER/dm-gallery:1.2.0
    container_name: dm-gallery
    restart: unless-stopped
    init: true
    stop_grace_period: 20s
    ports:
      - "4173:4173"
    environment:
      HOST: 0.0.0.0
      PORT: "4173"
      GALLERY_ROOT: /data/library
      GALLERY_DATA_DIR: /data/app
      GALLERY_SETUP_TOKEN: ${GALLERY_SETUP_TOKEN}
      TZ: UTC
    volumes:
      - /opt/dm-gallery/data:/data
    security_opt:
      - no-new-privileges:true
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"
```

In Portainer, add stack environment variables:

| Name | Value |
| --- | --- |
| `GALLERY_SETUP_TOKEN` | a long random token for the first start |

`TZ` is set to `UTC` in the stack example. Change that literal to your timezone
(e.g. `Europe/London`) if you prefer local timestamps.

Deploy, wait for the container to become healthy, then open:

```
http://<docker-host>:4173/login
```

Create the first admin with the setup token.

After the admin exists, remove `GALLERY_SETUP_TOKEN` from the stack environment and click
**Update the stack** (Portainer recreates the container). The setup endpoint is already closed,
but removing the token is good hygiene.

### Alternative first-admin bootstrap

Instead of the setup token, set these for the first start on an empty database:

```yaml
environment:
  GALLERY_ADMIN_NAME: Admin
  GALLERY_ADMIN_PASSWORD: a-long-random-password
```

Remove the password after the first start. This only creates an account when the database has
no users; it does not reset an existing password.

### If setup says "Setup is locked"

The container listens on `0.0.0.0`, so first-run setup requires a setup token or admin
bootstrap. Set one of the environment options above and update the stack.

---

## 5. Stack B — behind Nginx Proxy Manager

Recommended for HTTPS and a nicer URL.

### Create/attach a shared Docker network

If Nginx Proxy Manager (NPM) is already running on the same Docker host:

1. Portainer → **Networks**
2. Check the network NPM uses (for example `nginx-proxy-manager_default`) or create a new bridge
   network named `proxy`.
3. Attach NPM to that network if it is not already.
4. In the gallery stack, use it as an external network.

Example network:

```yaml
networks:
  proxy:
    external: true
    name: proxy
```

If your NPM network has a different name, change `name:` to the exact Docker network name.

### Gallery stack

```yaml
services:
  gallery:
    image: ghcr.io/YOUR_USER/dm-gallery:1.2.0
    container_name: dm-gallery
    restart: unless-stopped
    init: true
    stop_grace_period: 20s
    environment:
      HOST: 0.0.0.0
      PORT: "4173"
      GALLERY_ROOT: /data/library
      GALLERY_DATA_DIR: /data/app
      GALLERY_SETUP_TOKEN: ${GALLERY_SETUP_TOKEN}
      TZ: UTC
    volumes:
      - /opt/dm-gallery/data:/data
    networks:
      - proxy
    security_opt:
      - no-new-privileges:true
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"

networks:
  proxy:
    external: true
    name: proxy
```

Add `GALLERY_SETUP_TOKEN` in the stack environment for the first boot, exactly as in Stack A.

No host port is published. NPM reaches the container over the shared network.

### NPM proxy host

In NPM → **Hosts → Proxy Hosts → Add Proxy Host**:

- **Domain:** `gallery.example.com`
- **Scheme:** `http`
- **Forward Hostname/IP:** `dm-gallery` (the container name) or `gallery` (the Compose service
  name)
- **Forward Port:** `4173`
- **Block Common Exploits:** on
- **Websockets Support:** not required, but harmless
- **Access List:** optional
- **SSL:** request a Let's Encrypt certificate, enable Force SSL and HTTP/2
- **Advanced** tab:

```nginx
client_max_body_size 8g;
proxy_read_timeout 3600s;
proxy_send_timeout 3600s;
```

NPM sets `X-Forwarded-Proto`; the app marks its session cookie `Secure` for HTTPS.

Restart NPM after changing its networks if it cannot resolve `dm-gallery`.

---

## 6. Where to put media

Put media into the host path:

```
/opt/dm-gallery/data/library/
```

Example:

```
/opt/dm-gallery/data/library/character-art/
/opt/dm-gallery/data/library/maps/
/opt/dm-gallery/data/library/sourcebooks/
```

Use SMB, Synology File Station, SSH, or Portainer-managed volumes to copy files there. Do not
put files in `data/app`; that is the database.

The video/photo folders are scanned recursively. If Docker Desktop/network filesystems do not
emit file events, use **Rescan** in the sidebar.

### Migrating an existing local library

Stop any running non-Docker DM Gallery. Then:

```powershell
cd gallery-app
New-Item -ItemType Directory -Force ..\data\app, ..\data\library
Copy-Item -Recurse ..\collection ..\data\library\
Copy-Item -Recurse .\data\* ..\data\app\
```

Or on Linux/NAS:

```bash
mkdir -p ../data/app ../data/library
cp -a /old/library/. ../data/library/
cp -a ./data/. ../data/app/
```

Preserve relative folder paths (`collection/maps/...`) so tags and favorites in `data.json`
continue to resolve. Then point the Portainer volume at that `data` folder.

---

## 7. Update the stack

### Registry image

1. Build/push a new image tag.
2. Portainer → Stacks → `dm-gallery` → Editor.
3. Change the image tag (or keep `latest`).
4. Click **Update the stack**, and enable **Re-pull image** so Portainer pulls the new image.
5. Verify logs and sign in.

Use versioned tags for predictable rollback. The `data` folder is untouched.

### Git/build stack

Push the update to Git, then use **Pull and redeploy** (or GitOps updates if enabled). Confirm
the image was rebuilt. Data is untouched.

### Verify

Portainer shows the container health. Logs:

```
Portainer → Containers → dm-gallery → Logs
```

The app health check calls `/login` and should be healthy.

---

## 8. Backup and restore with Portainer

Everything persistent is under the host `data` folder:

```
data/app/       database, thumbnails, automatic backups
data/library/   media
```

- Use your NAS/server snapshot tool on the whole `data` folder.
- `data/app/backups/` has full automatic database copies, including password hashes.
- Admin Settings → **Download backup** is a sanitized metadata export (no password hashes or
  session secret).
- To restore, stop the stack, replace `data/app/data.json` with a backup, and start the stack.

Example from a shell:

```bash
cd /opt/dm-gallery/data/app
cp data.json data.json.before-restore
cp backups/data-2026-11-28.json data.json
```

Portainer's stack "Remove" does not delete the host `data` folder, but always verify the
volume path before removing anything.

---

## 9. Admin lockout recovery through Portainer

### Another admin exists

Sign in as that admin → account strip → **Manage members** → edit the locked admin → set a new
password.

### Sole admin is locked out

Stop the gallery stack first so it cannot overwrite `data.json`. Then deploy a temporary
one-off stack using the **same image** and data volume as the gallery stack:

```yaml
services:
  reset:
    image: ghcr.io/YOUR_USER/dm-gallery:1.2.0
    environment:
      GALLERY_NEW_PASSWORD: "a-new-long-password"
      GALLERY_DATA_DIR: /data/app
      GALLERY_ROOT: /data/library
    command: ["node", "reset-password.mjs", "Admin Name"]
    volumes:
      - /opt/dm-gallery/data:/data
```

Deploy it, wait for it to exit, and inspect its logs for:

```
Password updated for “Admin Name”.
```

If the gallery stack runs with `user: "1000:1000"`, add the same `user` value to the reset stack
so `data.json` does not become root-owned. If the gallery runs as root (the default), leave the
reset stack as root.

Then remove the temporary stack and start the gallery stack again. Sign in with the new
password.

If you don't know the exact admin name, run a one-off stack with this command instead:

```yaml
command:
  - node
  - -e
  - "const d=require('/data/app/data.json'); for (const u of d.users) console.log(u.name, u.isAdmin?'admin':'member')"
```

The names appear in the container logs. Then use the real reset command.

### Setup locked before the first admin

Set `GALLERY_SETUP_TOKEN` in the stack environment (or use the admin bootstrap variables) and
update/redeploy the stack. On a brand-new database this enables setup; it does not reset an
existing user password.

### If the admin profile no longer exists

Normal UI operations prevent deleting the last admin. If the data was edited manually or
corrupted, restore a full `data.json` backup from `data/app/backups` (or your NAS snapshot),
then restart. If you intentionally want to start over, remove `data/app/data.json`; this
deletes profiles, tags and favorites, but not media.

---

## 10. Non-root container option

The image runs as root by default so bind-mounted folders are writable without extra work. If
you prefer a non-root UID:

1. On the Docker host:

   ```bash
   chown -R 1000:1000 /opt/dm-gallery/data
   ```

2. Add to the stack:

   ```yaml
   user: "1000:1000"
   ```

3. Redeploy.

The entrypoint needs the mounted paths to be writable by that UID. On Windows Docker Desktop,
this is less relevant.

---

## 11. Portainer troubleshooting

**Stack deploys but the container stops.**
Check logs. Usually:
- `/data` is not writable by the container user.
- The host path does not exist/cannot be created.
- Port 4173 is already used by another stack/app.
- The image tag does not exist or private registry credentials are missing.

**"Setup is locked."**
Set `GALLERY_SETUP_TOKEN` or the admin bootstrap variables. Container binds `0.0.0.0`, so
setup is intentionally not open without one.

**502 from Nginx Proxy Manager.**
- The gallery and NPM containers must be on the same Docker network.
- Forward hostname should be `dm-gallery` or `gallery`; not `localhost` unless NPM is on the
  host network.
- Forward port must be `4173`.
- Restart NPM after network changes.

**Uploads fail with 413.**
Raise NPM's `client_max_body_size` (Advanced tab).

**Media isn't showing.**
- Files must be in `data/library`, not `data` or `data/app`.
- Click Rescan.
- Check that the Portainer volume path points to the folder you copied into.
- Verify the container can read the files (`docker exec` / container console).

**The app keeps signing me out after restarts.**
The `data/app` directory is not writable/persistent, so the session secret cannot be saved.
Check the volume path and permissions.

**I updated the image but Portainer still runs the old version.**
Use **Update the stack** with **Re-pull image**, or use a new version tag. A simple container
restart does not pull a new image.

**Portainer Web editor build fails.**
The web editor has no source files. Build and push an image (Strategy A), build on the host
(Strategy B), or use a Git stack (Strategy C). Do not use `build: .` in a Web editor stack
unless the build context exists on the target Docker host.

**Relative volume path ended up in Portainer's stack directory.**
Use an absolute host path such as `/opt/dm-gallery/data:/data`. Portainer's relative path
volume feature is a Business Edition feature and not needed here.

**Portainer agent / remote environment.**
All host paths refer to the Docker host managed by that environment, not the Portainer server.
Make sure the data folder is on the correct machine.

---

## 12. Portainer checklist

- [ ] Docker image built/pushed, or source reachable by a Git/build stack
- [ ] Absolute data path chosen on the Docker host
- [ ] `data/library` populated with media (or start empty)
- [ ] Portainer stack environment: `GALLERY_SETUP_TOKEN` set for first boot
- [ ] Stack deployed, healthy, logs checked
- [ ] First admin created, second admin created
- [ ] Setup token/admin password removed from stack env and stack updated
- [ ] HTTPS reverse proxy configured, or port restricted to trusted networks
- [ ] NPM upload limit and timeouts raised
- [ ] Backups cover the entire `data` folder
- [ ] Admin recovery procedure documented for the household/team
