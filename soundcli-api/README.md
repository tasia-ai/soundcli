# SoundCLI HTTP API

A single-user service for [baairon/soundcli](https://github.com/baairon/soundcli), pinned to npm package sndcli 1.7.0. Uses its headless commands and the current OS user's library. Streaming plays audio in your client. This service does not control the terminal player.

## Run with Docker Compose

From the repository root, use Docker with Compose v2. Create the key once in a new checkout. The command refuses to overwrite an existing .env file.

```bash
(umask 077; set -C; printf 'API_KEY=%s\n' "$(openssl rand -hex 32)" > .env)
docker compose up -d --build --wait
curl -fsS http://127.0.0.1:8788/health
```

For the examples below, export the same key and base URL in your shell.

```bash
export API_KEY="$(sed -n 's/^API_KEY=//p' .env)"
export BASE=http://127.0.0.1:8788
curl -fsS -H "Authorization: Bearer $API_KEY" "$BASE/v1/library"
```

Compose publishes only on host loopback. Set SOUNDCLI_PORT in .env to change the host port and adjust BASE accordingly. The service runs as node and stores music, settings, helper tools and queue data in a named volume mounted at /home/node. The default library is /home/node/Music/soundcli. This starts with a separate collection from the desktop app. The image installs the pinned npm release of sndcli. Changes to the upstream CLI source in the checkout are not compiled into the image.

Use `docker compose logs -f api` to follow logs. Use `docker compose down` to stop and retain the volume. Adding `-v` deletes the collection and settings.

## Run locally

Use Node.js 24 LTS and npm. In the extracted directory, run the following in Bash.

```bash
npm ci --ignore-scripts
export API_KEY="$(node -p "require('node:crypto').randomBytes(32).toString('hex')")"
export BASE=http://127.0.0.1:8788
npm start &
curl -fsS --retry 5 --retry-connrefused "$BASE/health"
curl -fsS -H "Authorization: Bearer $API_KEY" "$BASE/v1/library"
```

Keep the key in your service's secret store if it should survive a restart. API_KEY must contain 24–256 printable ASCII characters without spaces. The default HOST is 127.0.0.1 and PORT is 8788. Keep this on a trusted machine. The key grants access to the whole collection and can trigger large downloads. Use TLS and access controls before allowing remote access. No browser CORS or query-string key support.

For the existing desktop library, run as the same user with the same environment. Check the directory with `npx --no-install sndcli config get libraryDir`. SoundCLI may fetch helper tools such as yt-dlp on first use and needs outbound connectivity. Only submit material you have permission to download. Spotify metadata is matched to YouTube audio by SoundCLI.

## Example session

Replace the example URL. Run in the shell that holds API_KEY and BASE.

```bash
curl -i -H "Authorization: Bearer $API_KEY" -H 'Content-Type: application/json' \
  -d '{"links":["https://soundcloud.com/artist/track"],"into":"DJ Set"}' "$BASE/v1/add"

# Use the Location path returned above, or list recent jobs
curl -sS -H "Authorization: Bearer $API_KEY" "$BASE/v1/jobs"
curl -sS -H "Authorization: Bearer $API_KEY" "$BASE/v1/jobs/REPLACE_WITH_JOB_ID"
curl -sS -H "Authorization: Bearer $API_KEY" "$BASE/v1/library?q=DJ&limit=20"

# Copy a stream field from the library response into STREAM, including its leading slash
STREAM='/v1/audio?id=local%3ATest.mp3'
curl -f -H "Authorization: Bearer $API_KEY" "$BASE$STREAM" -o sample.mp3
```

## Routes

All routes except GET /health require the Authorization header. POST jobs return HTTP 202 and a Location header. Send application/json for link operations.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | /health | API liveness only |
| POST | /v1/add | Download now |
| POST | /v1/watch | Record current contents and follow future additions |
| GET | /v1/watch | CLI watch listing in the text field |
| POST | /v1/unwatch | Stop watching, keep saved files |
| POST | /v1/sync | Check all watches and resume pending CLI work, no body needed |
| GET | /v1/jobs | Recent jobs, newest first |
| GET | /v1/jobs/{id} | Status, last 100 events and last 4096 characters of diagnostics |
| GET | /v1/library | Search title, artist, playlist or tab with q, offset and limit (1–500, default 100) |
| GET, HEAD | /v1/audio?id=... | Use the returned stream path. Supports one byte range per request |

Link operations accept an object with links (1–20 HTTPS URLs from YouTube, SoundCloud or open.spotify.com). For add and watch, optional into names a single collection using letters, numbers, spaces, underscores and hyphens, beginning with a letter or digit. Set all to true only to request whole profiles. Unsupported input returns 400 or 415. The CLI may reject an accepted job later.

Jobs run serially with up to 20 waiting (429 when full) and a six-hour process timeout. States are queued, running, completed, failed, paused (exit 75), and handed_off (another SoundCLI instance accepted work). Inspect summary.failed even when completed. Close the dashboard before submitting for direct progress reports. SoundCLI may resume work from older runs, so event counts are per CLI run. API history is in memory (100 jobs) and disappears on restart. SoundCLI maintains its own queue and files on disk. Library results cache for up to ten seconds or until a job finishes. Local files are indexed by SoundCLI during add, sync or dashboard startup.

## Verification

Run `npm test` on Linux. The integration test starts a temporary server with isolated configuration and a small fixture index. It checks authentication, rejected links, job polling, profile protection, library search, byte ranges and path containment. It does not download a song. SoundCLI setup may require network access. Other platforms skip this test.
