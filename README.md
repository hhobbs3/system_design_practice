# Directory

A user directory behind an nginx load balancer. Two web servers share one image. Writes go to a PostgreSQL primary. Reads go to a streaming replica, and fall back to the primary if that replica is down.

This is step 5 of a local walkthrough of Chapter 1 in *System Design Interview* by Alex Xu (ByteByteGo). The full sequence, from a single server through replication, cache, and sharding, is in [DESIGN.md](DESIGN.md).

## Run

[Docker Desktop](https://www.docker.com/products/docker-desktop/) has to be running.

Step 4 used a service named `postgres`. If that container is still around, remove it before starting this step. The new volumes start empty, so the schema and seed run again.

```powershell
docker compose down --remove-orphans
docker compose up --build
```

| | |
| --- | --- |
| Site | http://localhost:8080 |
| John Smith (user 12) | http://localhost:8080/users/12 |
| Same user as JSON | http://localhost:8080/api/users/12 |
| The server that answered | http://localhost:8080/health |

`docker compose ps` shows five services. `lb` publishes port `8080` and proxies to the web tier. `web1` and `web2` publish nothing: only containers on the Compose network can reach them. `postgres-primary` and `postgres-replica` are the same, at `postgres-primary:5432` and `postgres-replica:5432`. Each web log says it connected to the primary and to the replica. The primary log shows the schema and seed on a fresh data volume. The replica log shows a base backup, then Postgres starting in recovery.

The home page reads `/health` and shows `X-Server-Id`. The user list and a profile show `X-Db-Role` for that read. Reload the page and the server id changes between `web1` and `web2`. The database role stays `replica` while both databases are up.

Stop the foreground process with Ctrl+C. `docker compose down` removes the containers and leaves the named volumes `postgres_primary_data` and `postgres_replica_data`, so the next start serves the same rows and does not clone the primary again. `docker compose down -v` deletes those volumes. The next start creates empty databases, runs `db/schema.sql` and `db/seed.sql` on the primary, and clones that into the replica.

After a code change, run `docker compose up --build` so the web image is rebuilt.

## Writes on the primary, reads on the replica

Most requests read. The primary accepts `POST`, `PUT`, and `DELETE`. `GET /api/users` and `GET /api/users/:id` use the replica. Streaming replication copies the primary's write-ahead log to the replica, which applies it and serves the new row. The copy is asynchronous: a read can still show the previous row for a moment after a write. On this machine that gap is usually a fraction of a second. The profile page waits briefly for the replica to catch up before it replaces the form with the read.

Every API response names the database that did the work:

```powershell
curl.exe -sI http://localhost:8080/api/users/12
```

`X-Db-Role` is `replica`. `X-Server-Id` is still `web1` or `web2`.

Edit John Smith from http://localhost:8080/users/12. Change the first name and save. That `PUT` is handled by the primary (`X-Db-Role: primary` on the response). The page then reloads the profile from the read path. The replica has the new name once it applies the log:

```powershell
docker compose exec postgres-replica psql -U directory -d directory -c "SELECT first_name FROM users WHERE id = 12;"
```

The primary shows the replica connection:

```powershell
docker compose exec postgres-primary psql -U directory -d directory -c "SELECT application_name, state, sync_state FROM pg_stat_replication;"
```

`application_name` is `postgres-replica`, `state` is `streaming`, and `sync_state` is `async`. Put the name back with the same `PUT` and `"firstName":"John"`, or reset both volumes with `docker compose down -v`.

Add a user from the list page. The new id is chosen on the primary. The profile URL loads that user from the replica. Delete is on the edit form and also runs on the primary.

There is one primary and one replica. The app does not write to both, and it does not do circular replication.

## When the replica stops

Reads are supposed to keep working. Stop the replica and request the user again:

```powershell
docker compose stop postgres-replica
curl.exe -sI http://localhost:8080/api/users/12
```

`X-Db-Role` is `primary` and `X-Db-Fallback` is `replica`. The page says the replica is unavailable. The first read after the stop can take about a second: that is the read pool giving up on the replica before it uses the primary. The site still lists and edits users. Those writes sit on the primary, and the replication slot holds the log until the replica is back.

```powershell
docker compose start postgres-replica
```

The replica uses the data volume it already has and streams what it missed. It does not clone again. After it is accepting connections, `X-Db-Role` on a read is `replica` again. Don't leave the replica stopped across a long stretch of writes. The slot keeps the primary's log until the replica has applied it.

Stopping `web1` still leaves the site on `web2`, as in the load-balancer step. Stopping `lb` takes the site down, because nothing else publishes port `8080`.

## When the primary stops

A replica can be promoted so it accepts writes. This drill does that promotion and then stops. It does not teach the web tier a new write address. Multi-primary stays out.

From the repo root:

```powershell
.\scripts\promote-replica.ps1 -Yes
```

The script prints `pg_is_in_recovery()` (`t` means replica), stops `postgres-primary`, and runs `pg_promote()` on `postgres-replica`. The flag flips to `f`. That server is now a primary and will not follow the old one again.

Reads still use `postgres-replica`, so the site keeps loading. Writes still use `postgres-primary`, which is stopped, so an edit returns `503` and `{ "error": "Primary is unavailable" }`. Rebuild the pair (this deletes both database volumes):

```powershell
docker compose down -v
docker compose up --build
```

## The cap on each server

Each web server still has the same ceiling:

```yaml
cpus: "0.50"
memory: 128M
```

`/health` reads those caps from the container that answered. It does not query either database. Raising `cpus` or `memory` makes one box bigger. A second server is the other direction. Two capped servers, plus a replica for reads, are the capacity this step adds.

`docker stats --no-stream` prints each web container’s memory cap in the `LIMIT` column.

## Why this stays on SQL

A user, one address, and zero or more phone numbers are related rows with a fixed shape. The profile response is a join. The table is small, and nothing about it is a blob, a document, or a latency-critical key lookup. A relational database is the ordinary choice here. The primary and the replica are that same database, split so reads can scale and a dead replica is not a dead site. Cache, sessions, and sharding come in later steps, when the chapter introduces them.

## Architecture

A browser resolves `localhost` and sends HTTP to nginx. nginx forwards the request to `web1` or `web2`. That process serves the React app and the JSON API. A write uses `postgres-primary`. A read uses `postgres-replica`, unless that connection fails, in which case the same query runs on the primary. The primary streams its write-ahead log to the replica.

```mermaid
flowchart LR
  browser[Browser]
  lb["nginx :8080"]
  web1["web1, 0.50 CPU, 128 MB"]
  web2["web2, 0.50 CPU, 128 MB"]
  primary[("postgres-primary")]
  replica[("postgres-replica")]

  browser --> lb
  lb --> web1
  lb --> web2
  web1 -->|writes| primary
  web2 -->|writes| primary
  web1 -->|reads| replica
  web2 -->|reads| replica
  primary -->|WAL| replica
```

`nginx/nginx.conf` is the public entry. `server/src/index.js` handles a request that reaches a web server in this order:

1. Set `X-Server-Id` to this container’s `SERVER_NAME`.
2. `GET /health` returns that name, the process RSS, and the container CPU and memory limits.
3. `GET /api/users` and `GET /api/users/:id` read the replica and return JSON. `X-Db-Role` is `replica`, or `primary` with `X-Db-Fallback: replica` when the replica did not answer.
4. `POST /api/users`, `PUT /api/users/:id`, and `DELETE /api/users/:id` write the primary. `X-Db-Role` is `primary`.
5. Any other path that matches a built file (the React app, CSS, JS) is returned as that file.
6. Any other non-API path gets `index.html`. The React router then renders the list or a profile. A direct visit to `/users/12` works because of this.

The image build does the split once: the Dockerfile compiles the React app, then the runtime image runs Node with those static files and the API. `web1` and `web2` run that image. Each opens a pool to `DATABASE_WRITE_URL` and a pool to `DATABASE_READ_URL`. Schema and seed belong to the primary, in `db/schema.sql` and `db/seed.sql`, which Postgres runs only when the primary volume is empty. `db/primary-init.sh` creates the `replicator` role on that same first start. `db/replica-entrypoint.sh` clones the primary into the replica volume if that volume is empty, then starts Postgres as a hot standby.

## API

Every response includes `X-Server-Id: web1` or `X-Server-Id: web2`. API responses also include `X-Db-Role`.

| Method and path | Database | Result |
| --- | --- | --- |
| `GET /health` | neither | The answering server’s name, process RSS, and CPU and memory limits |
| `GET /api/users` | replica | Every user, ordered by last name, then first name |
| `GET /api/users/12` | replica | One user |
| `GET /api/users/999` | replica | `404` and `{ "error": "User not found" }` |
| `GET /api/users/abc` | neither | `400` and `{ "error": "User id must be a number" }` |
| `POST /api/users` | primary | `201` and the created user. The id is assigned on the primary |
| `PUT /api/users/12` | primary | The updated user |
| `DELETE /api/users/12` | primary | `204` and an empty body |

`POST` and `PUT` take a JSON body:

```json
{
  "firstName": "John",
  "lastName": "Smith",
  "address": {
    "streetAddress": "21 2nd Street",
    "city": "New York",
    "state": "NY",
    "postalCode": 10021
  },
  "phoneNumbers": ["212 555-1234", "646 555-4567"]
}
```

`phoneNumbers` can be empty. Each number is one entry. A missing field, a non-numeric postal code, or more than 10 numbers returns `400` and `{ "error": "..." }`.

User 12 is the object shape used in the chapter. The profile page prints this same payload under **API response**.

## Data

Three tables in the `directory` database, on both servers once the replica has caught up:

| Table | Holds |
| --- | --- |
| `users` | `id`, first name, last name |
| `addresses` | One address per user: street, city, state, postal code |
| `phone_numbers` | Zero or more numbers per user |

Seeded users:

| Id | Name | City |
| --- | --- | --- |
| 7 | Mina Cho | Seattle |
| 3 | Ada Okonkwo | Chicago |
| 18 | Luis Ortega | Austin |
| 24 | Priya Raman | San Jose |
| 12 | John Smith | New York |

The application role is `directory` with password `directory`. The replica connects as `replicator` with password `replicator`. Both passwords are only for this local Compose network. Neither Postgres service is reachable from the host.

## Layout

| Path | Role |
| --- | --- |
| `client/` | React + Vite source. The image build emits the static site. |
| `server/src/index.js` | The HTTP server, `X-Server-Id`, `X-Db-Role`, and the user routes |
| `server/src/db.js` | Reads, writes, and replica fallback |
| `server/src/userInput.js` | Checks a create or update body |
| `nginx/nginx.conf` | The load balancer. Port 8080 on the host, web servers on the Compose network |
| `db/schema.sql` | Tables, applied when the primary volume is first created |
| `db/seed.sql` | The five users, applied with the schema |
| `db/primary-init.sh` | Replication role and `pg_hba.conf` line, applied with the schema |
| `db/replica-entrypoint.sh` | Clone the primary, then run as a hot standby |
| `scripts/promote-replica.ps1` | Stop the primary and promote the replica |
| `Dockerfile` | Multi-stage image: build the client, then run the server. `web1` and `web2` both run it |
| `docker-compose.yml` | `lb` on port `8080`, `web1` and `web2` with a CPU and memory cap and no host port, primary and replica with no published port |
| `DESIGN.md` | Later steps in the chapter |
