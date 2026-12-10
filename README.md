# Directory

A user directory behind an nginx load balancer. Two web servers share one image and one PostgreSQL database. The browser only has the balancer’s address.

This is step 4 of a local walkthrough of Chapter 1 in *System Design Interview* by Alex Xu (ByteByteGo). The full sequence, from a single server through a load balancer, replication, cache, and sharding, is in [DESIGN.md](DESIGN.md).

## Run

[Docker Desktop](https://www.docker.com/products/docker-desktop/) has to be running.

```powershell
docker compose up --build
```

| | |
| --- | --- |
| Site | http://localhost:8080 |
| John Smith (user 12) | http://localhost:8080/users/12 |
| Same user as JSON | http://localhost:8080/api/users/12 |
| The server that answered | http://localhost:8080/health |

`docker compose ps` shows four services. `lb` publishes port `8080` and proxies to the web tier. `web1` and `web2` publish nothing: only containers on the Compose network can reach them, at `web1:8080` and `web2:8080`. `postgres` is the same, at `postgres:5432`. Each web log says it connected to PostgreSQL and is listening. The postgres log shows the schema and seed scripts on a fresh data volume.

The home page reads `/health` and shows `X-Server-Id`, process memory, and that server’s CPU cap. Reload the page, or open a profile, and the id changes between `web1` and `web2`.

Stop the foreground process with Ctrl+C. `docker compose down` removes the containers and leaves the named volume `postgres_data`, so the next start serves the same rows and does not run the seed again. `docker compose down -v` deletes that volume. The next start creates an empty database and runs `db/schema.sql` and `db/seed.sql`.

After a code change, run `docker compose up --build` so the web image is rebuilt. Logs are `docker compose logs`. The balancer log line includes the upstream address it chose.

## One address, two servers

Clients use the load balancer. The web servers sit on the Compose network and have no host port, which is this setup’s private address.

Every response from a web server carries the server that handled it:

```powershell
curl.exe -sI http://localhost:8080/api/users/12
```

`X-Server-Id` is `web1` or `web2`. Run it a few times and the value alternates. Round-robin is per request, so a page load (the document, the health check, the API call) can touch both servers. The React files are the same on both, and both read the same rows.

A refused or timed-out connection counts as a failure (`max_fails=1`). nginx retries that request on the other server and skips the failed one for 5 seconds (`fail_timeout`). While a server is down, about one request every five seconds pays a one-second connect timeout. That request is the check that the server is still gone, and the response still comes from the healthy one.

## When one server stops

Stop `web1` and keep using the site:

```powershell
docker compose stop web1
```

http://localhost:8080 still loads. `X-Server-Id` stays `web2`. `docker compose ps` shows `web1` stopped and `lb`, `web2`, and `postgres` running. The rows are untouched.

Start `web1` again:

```powershell
docker compose start web1
```

Within a few seconds, refreshes show `web1` again. It rejoins with the same image and the same database. Nothing was copied onto it by hand.

Stopping `lb` takes the site down even while both web servers are healthy, because nothing else publishes port `8080`. Start it again with `docker compose start lb`.

## The cap on each server

Each web server still has the same ceiling:

```yaml
cpus: "0.50"
memory: 128M
```

`/health` reads those caps from the container that answered:

```json
{
  "server": "web1",
  "memory": {
    "rssBytes": 45088768,
    "limitBytes": 134217728
  },
  "cpuLimit": 0.5
}
```

`server` matches `X-Server-Id`. `limitBytes` is 128 mebibytes on that container. Raising `cpus` or `memory` makes one box bigger. A second server is the other direction: same cap, more machines. Two capped servers are the capacity this step adds.

`docker stats --no-stream` prints each web container’s memory cap in the `LIMIT` column.

## Why this stays on SQL

A user, one address, and zero or more phone numbers are related rows with a fixed shape. The profile response is a join. The table is small, and nothing about it is a blob, a document, or a latency-critical key lookup. A relational database is the ordinary choice here. Cache, sessions, and sharding come in later steps, when the chapter introduces them.

## Architecture

A browser resolves `localhost` and sends HTTP to nginx. nginx forwards the request to `web1` or `web2`. That process serves the React app and the JSON API, and reads users from PostgreSQL. The host reaches `web1` and `web2` only through nginx.

```mermaid
flowchart LR
  browser[Browser]
  lb["nginx :8080"]
  web1["web1, 0.50 CPU, 128 MB"]
  web2["web2, 0.50 CPU, 128 MB"]
  db[("postgres, private network")]

  browser --> lb
  lb --> web1
  lb --> web2
  web1 --> db
  web2 --> db
```

`nginx/nginx.conf` is the public entry. `server/src/index.js` handles a request that reaches a web server in this order:

1. Set `X-Server-Id` to this container’s `SERVER_NAME`.
2. `GET /health` returns that name, the process RSS, and the container CPU and memory limits. It does not query PostgreSQL.
3. `GET /api/users` and `GET /api/users/:id` read PostgreSQL and return JSON. This is the mobile-client path from the chapter. It is mounted at `/api` so the site can use `/users/:id` as a page.
4. Any other path that matches a built file (the React app, CSS, JS) is returned as that file.
5. Any other non-API path gets `index.html`. The React router then renders the list or a profile. A direct visit to `/users/12` works because of this.

The image build does the split once: the Dockerfile compiles the React app, then the runtime image runs Node with those static files and the API. `web1` and `web2` run that image. Each opens a connection pool to `DATABASE_URL` and does not create tables. Schema and seed belong to the database server, in `db/schema.sql` and `db/seed.sql`, which Postgres runs only when the data volume is empty.

## The data survives a new web container

Stopping either web container does not touch Postgres. Recreating one connects to the same volume and serves the same users.

```powershell
docker compose exec postgres psql -U directory -d directory -c "UPDATE users SET first_name = 'Jonathan' WHERE id = 12;"
docker compose up -d --force-recreate --no-deps web1
docker compose restart lb
```

http://localhost:8080/api/users/12 then returns `"firstName": "Jonathan"`, from whichever server handles the request. Recreate restarts `web1` on a new address, and nginx resolves upstream names at startup, so the balancer is restarted to pick that address up. Put the name back with the same command and `'John'`, or reset the whole database with `docker compose down -v` and `docker compose up --build`.

## API

Every response includes `X-Server-Id: web1` or `X-Server-Id: web2`.

| Method and path | Result |
| --- | --- |
| `GET /health` | The answering server’s name, process RSS, and CPU and memory limits |
| `GET /api/users` | Every user, ordered by last name, then first name |
| `GET /api/users/12` | One user |
| `GET /api/users/999` | `404` and `{ "error": "User not found" }` |
| `GET /api/users/abc` | `400` and `{ "error": "User id must be a number" }` |

User 12 is the object shape used in the chapter:

```json
{
  "id": 12,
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

The profile page prints this same payload under **API response**.

## Data

Three tables in the `directory` database:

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

The database role is `directory` with password `directory`. That password is only for this local Compose network. Postgres is not reachable from the host.

## Layout

| Path | Role |
| --- | --- |
| `client/` | React + Vite source. The image build emits the static site. |
| `server/src/index.js` | The HTTP server, `X-Server-Id`, and `GET /health` |
| `server/src/db.js` | Queries against PostgreSQL |
| `nginx/nginx.conf` | The load balancer. Port 8080 on the host, web servers on the Compose network |
| `db/schema.sql` | Tables, applied when the Postgres volume is first created |
| `db/seed.sql` | The five users, applied with the schema |
| `Dockerfile` | Multi-stage image: build the client, then run the server. `web1` and `web2` both run it |
| `docker-compose.yml` | `lb` on port `8080`, `web1` and `web2` with a CPU and memory cap and no host port, `postgres` with no published port |
| `DESIGN.md` | Later steps in the chapter |
