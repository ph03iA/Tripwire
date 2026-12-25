# Running Tripwire

For whoever looks after the server (PRD P6). Tripwire runs as one process with one Postgres database. What your app sends it is in [the live API](live-api.md), and what your fraud team does with it in [the desk](desk.md).

**Something's wrong right now?** Go to [when something goes wrong](#when-something-goes-wrong).

## Start it

You need Docker, version 25 or later.

1. Put two settings in `.env`, in the repo's folder. Make a different value for each with `openssl rand -hex 32`, or with `node -p "require('crypto').randomBytes(32).toString('hex')"`.
   ```
   TRIPWIRE_API_KEYS=<the key your app will send>
   POSTGRES_PASSWORD=<letters and digits only>
   ```
2. Run `docker compose up --build --wait`. It builds the image, starts Postgres and Tripwire, and returns once Tripwire answers.
3. Check it: http://127.0.0.1:8788/health says `{"ok":true}`.

It starts in shadow mode, where it stops nobody.

| Setting | What it's for |
| --- | --- |
| `TRIPWIRE_API_KEYS` | Needed. The keys your app may use, separated by commas, each at least 32 characters. |
| `POSTGRES_PASSWORD` | Needed with compose, for the Postgres it starts. |
| `TRIPWIRE_MODE` | `shadow` (the default), `step-up` or `enforce`: [three modes](live-api.md#three-modes). |
| `TRIPWIRE_ANALYSTS` | Who may sign in at the desk. Without anyone, there's no desk. To add someone, run `docker compose run --rm --no-deps tripwire node packages/engine/dist/live/analyst-cli.js asha reviewer`, and put the entry it prints here. |
| `TRIPWIRE_MEKO`, `TRIPWIRE_ID_KEY`, `MEKO_API_KEY` | [Sharing signals with Meko](live-api.md#sharing-signals-with-meko). Off by default. |
| `DATABASE_URL` | Without compose: your own Postgres, version 14 or later. |
| `TRIPWIRE_HOST` | Without compose: the address it listens on. By default only this computer reaches it; the image sets `0.0.0.0`. |

After changing a setting, run `docker compose up --wait`.

**Without compose,** the image needs `DATABASE_URL` and `TRIPWIRE_API_KEYS`, and listens on ports 8788 and 8789. **Without Docker,** run `npm ci`, `npm run build` and `npm run live`, with Node 22 or later.

## Let others reach it

Compose opens both ports to this computer only.

- **The API (8788)** is for your app's server and nobody else. The key travels with every request, so use https or a private network.
- **The desk (8789)** needs https, or browsers won't keep anyone signed in. Give it a host name of its own, open only to your own network. With [Caddy](https://caddyserver.com), which gets the certificate by itself:
  ```
  desk.example.com {
      reverse_proxy 127.0.0.1:8789
  }
  ```
- **Postgres** can't be reached from outside. Leave it that way.

## What to watch

**`GET /health`** needs no key. It says 200 if the database just answered in time, and 503 if not. Don't have anything restart Tripwire over it: that wouldn't bring a database back, and Tripwire connects again by itself.

**`GET /metrics`** needs an API key, and is in Prometheus' text format. Its counts start again from 0 at every start.

| Metric | Look into it when |
| --- | --- |
| `tripwire_database_up` | It's 0 for more than a minute. |
| `tripwire_request_seconds` | More than 5 in 100 take over 0.25 seconds. |
| `tripwire_requests_total` | `status="503"` grows: your app is going on without answers. Or `400` or `409` does: it's sending something wrong. |
| `tripwire_answers_total` | The share of any `action` but `ALLOW` jumps: it's an attack, or Tripwire is stopping the wrong people. |
| `tripwire_cases_waiting` | It keeps growing: nobody is reviewing them. |
| `tripwire_codes_waiting` | It's much higher than usual: codes aren't arriving, or your app isn't reporting how they went. |
| `tripwire_signals_unsent` | It keeps growing: Meko is down, or its quota is used up. It's only there while sharing is on. |

**The log** is `docker compose logs --no-log-prefix tripwire`: one JSON object a line, with `at`, `level` and `msg`. It doesn't name customers. What happened to one of them is at the desk.

## When something goes wrong

**It's stopping real customers.** Set `TRIPWIRE_MODE=shadow` in `.env` and run `docker compose up --wait`. From then on it stops nobody, and it forgets nothing. Then find out why at the desk, where a reviewer can take a wrong pattern out of use.

| What you see | What to do |
| --- | --- |
| One customer can't get in | At the desk, a reviewer gives their device one more code. |
| `no answer within 800 ms`, and health is 503 | The database is slow or gone. Look at Postgres. Tripwire is back within about 10 seconds of it, and until then your app does [what the guide says](live-api.md#when-tripwire-doesnt-answer). |
| `its turn didn't come within 600 ms` | More came in than it can take. If it isn't a short peak, it needs a faster machine: a second copy can't share the work. |
| `another Tripwire is using this database` | Stop the other one. This one keeps trying, and takes over within about a minute. |
| `the database is at version 6, and this Tripwire only knows 5` | A newer Tripwire has run on this database. Run that one, or [go back](#update-it-and-go-back) with a backup. |
| `sharing signals with Meko failed` | Nothing is lost, and no decision needs it. It's sent later. |

## Back up and restore

A backup holds your customers' data, so guard it as you guard the database. If somebody else runs your Postgres for you, use their backups instead.

**Back up** while it runs:

```bash
docker compose exec db pg_dump -U tripwire -Fc -f /tmp/tripwire.dump tripwire
docker compose cp db:/tmp/tripwire.dump tripwire.dump
```

Then move `tripwire.dump` to another machine.

**Restore.** This replaces everything in the database:

```bash
docker compose stop tripwire
docker compose cp tripwire.dump db:/tmp/tripwire.dump
docker compose exec db pg_restore -U tripwire --clean --create -d postgres /tmp/tripwire.dump
docker compose start tripwire
```

Tripwire no longer knows what came in after the backup. If your app still has it, send it again in the order it happened. In tests, Tripwire then ended up exactly where it would have been without the restore.

Try a restore before you need one. Without Docker, the database is the folder `live-db/`: stop Tripwire, then copy it.

## Update it, and go back

1. Back up.
2. `git pull`, then `docker compose up --build --wait`.

It brings the database up to date by itself. For the second or two it's away, your app goes on without it and sends its requests again. Everyone at the desk has to sign in again.

**To go back,** check out the older version and run the same command. If the newer one had changed the database, the older one won't start, and says so in the log. Then restore the backup you made before the update.

**A new major version of Postgres** can't read the old one's files:

1. Run `docker compose stop tripwire`, and back up.
2. Run `docker compose down --volumes`. This deletes the database, so first make sure that you have `tripwire.dump`.
3. Change `postgres:18` in `compose.yaml`, and run `docker compose up --wait db`.
4. Run the restore's two middle commands, then `docker compose up --build --wait`.

## Replace a key

| Key | How |
| --- | --- |
| API key | Add the new one to `TRIPWIRE_API_KEYS` and run `docker compose up --wait`. Switch your app over, then take the old one out the same way. |
| An analyst's password | Make a new entry, as for a new analyst, and put it in place of the old one. |
| `POSTGRES_PASSWORD` | Change it in Postgres first: `docker compose exec db psql -U tripwire -c "\password"`. Then change it in `.env`, and run `docker compose up --wait`. |
| `TRIPWIRE_ID_KEY` | Leave it: with a new one, new signals no longer link to old ones in Meko. |

## Try it under load

`npm run load -- --url http://127.0.0.1:8788 --rate 50` sends two weeks of a small, made-up payments app, with attacks in it, at 50 events a second. It reads the API key from `.env`, and needs `npm ci` first. It says how fast the answers came, and fails if a request failed, if more than 5 in 100 took 300 ms or longer, or if Tripwire stopped nothing.

**Never run it on your real database:** its 150 made-up customers stay there.

On the laptop Tripwire was built on, with 100,000 events on record, it kept up with 200 events a second: 95 in 100 were answered within 7 ms.

## Before real customers

- **Start in [shadow mode](live-api.md#three-modes),** and compare its answers with what really happened.
- **Get a security review and legal advice.** It holds where your customers log in from, and what they pay.
- **It never deletes anything.** There's no tool yet to remove one customer, or what's older than you may keep. In a test, 100,000 events and 370,000 signals took about 500 MB.
- **There's one copy at a time.** If its machine is lost, start it on another one with the same database. Until then, your app goes on without it.
- **It doesn't send the codes.** Your app does, and reports how they went.
