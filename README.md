# Directory

A user directory behind an nginx load balancer. Sign-in is a session id in a cookie and a session record in Redis, so either web server can handle the next request. JS, CSS, and images sit on an origin server. The browser loads them from an edge that keeps each object for 30 seconds. The two web servers share one image, that Redis, and one PostgreSQL pair. A profile read checks Redis first. A miss loads the user from the replica and stores it for 60 seconds. Writes go to the primary, and an edit or delete drops the cached profile.

This is step 8 of a local walkthrough of Chapter 1 in *System Design Interview* by Alex Xu (ByteByteGo). The full sequence, from a single server through replication, cache, a CDN, a stateless web tier, and sharding, is in [DESIGN.md](DESIGN.md).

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
| Session | http://localhost:8080/api/session |
| Edge | http://localhost:8081 |
| Origin | http://localhost:8082 |
| Logo through the edge | http://localhost:8081/images/logo.png?v=1 |

`docker compose ps` shows eight services. `lb` publishes port `8080` and proxies to the web tier. `edge` publishes `8081`. `origin` publishes `8082`. The browser is the client for those two, which is why they have host ports. `web1` and `web2` publish nothing: only containers on the Compose network can reach them. `redis` is the same, at `redis:6379`. `postgres-primary` and `postgres-replica` listen at `postgres-primary:5432` and `postgres-replica:5432`. Each web log says it connected to the primary, to the replica, and to Redis, and that sessions are in Redis.

The home page reads `/health` and shows `X-Server-Id`, and it reads `/api/session`. The logo block shows which host served the file and `X-Cache-Status` when the edge did. The user list shows `X-Db-Role` for that read. A profile shows `X-Cache` for Redis, and a Sign in button. Reload the page and the server id changes between `web1` and `web2`. A Redis session stays signed in across that change.

Stop the foreground process with Ctrl+C. `docker compose down` removes the containers and leaves the named volumes `postgres_primary_data` and `postgres_replica_data`. Redis has no volume, and the edge cache is only the container's disk, so the profile cache, the sessions, and the edge cache disappear with their containers. The origin files are in the origin image. `docker compose down -v` also deletes the database volumes. The next start creates empty databases, runs `db/schema.sql` and `db/seed.sql` on the primary, and clones that into the replica.

After a code change, run `docker compose up --build` so the web image and the origin image are rebuilt. The edge uses the stock nginx image and the config in `edge/nginx.conf`. The load balancer uses `nginx/nginx.conf`.

## Stateless web tier

Sign in on a profile, for example http://localhost:8080/users/12. There is no password. This step is about where the session lives: a random id in the browser, and the session record in a store every web server can read.

`POST /api/session` with `{ "userId": 12 }` checks that the user exists, then creates the session. The response sets a cookie named `sid`. The value is 16 random bytes, hex encoded. Redis stores JSON at `session:` plus that id: the user id, and the name of the web server that created it (`createdBy`). The key and the cookie both last one hour. The cookie is `HttpOnly` and `SameSite=Lax`. The site is HTTP on localhost, so it is not marked `Secure`. The POST body includes `sessionId`, which is the same value as the cookie. That field is how you find the Redis key. The page does not print it.

`GET /api/session` is what the page calls on each load. A known id is `X-Session: HIT`. `X-Session-Created-By` is the server that handled sign-in. `X-Server-Id` is the server that handled this request. Those two names can differ, and the session still loads. No cookie, or an id the store does not have, is `X-Session: MISS` and `{ "signedIn": false }`. A dead cookie is cleared. `X-Session-Store` is `redis`.

```powershell
Set-Content -Path $env:TEMP\directory-session.json -Value '{"userId":12}' -Encoding ascii
curl.exe -s -D - -c $env:TEMP\directory-session.txt -H "Content-Type: application/json" --data-binary "@$env:TEMP\directory-session.json" http://localhost:8080/api/session
curl.exe -sI -b $env:TEMP\directory-session.txt http://localhost:8080/api/session
curl.exe -sI -b $env:TEMP\directory-session.txt http://localhost:8080/api/session
```

The body is a file so curl receives the JSON bytes as they are. The POST response is `201`, with `X-Session: HIT` and `X-Session-Created-By` set to whichever server accepted the sign-in. The body has `sessionId`. The two GET responses are `X-Session: HIT`. `X-Session-Created-By` stays the same. `X-Server-Id` is whichever server the load balancer chose, and it can change between the two curls. The Redis key:

```powershell
docker compose exec redis redis-cli GET session:<sessionId>
docker compose exec redis redis-cli TTL session:<sessionId>
```

Replace `<sessionId>` with the id from the POST body. `GET` prints the user id and `createdBy`. `TTL` is a number of seconds at or under 3600.

`KEYS` lists every session when you do not have the id handy:

```powershell
docker compose exec redis redis-cli KEYS session:*
```

Sign out from the page, or with DELETE. The key is removed and the cookie is cleared. The next GET is a miss.

```powershell
curl.exe -sI -b $env:TEMP\directory-session.txt -X DELETE http://localhost:8080/api/session
curl.exe -sI -b $env:TEMP\directory-session.txt http://localhost:8080/api/session
```

The delete is `204`. The following GET is `X-Session: MISS`.

Stop the server that created the session. The key is in Redis, so the other server still answers `HIT`:

```powershell
docker compose stop web1
curl.exe -sI -b $env:TEMP\directory-session.txt http://localhost:8080/api/session
docker compose start web1
```

`X-Server-Id` is `web2` while `web1` is stopped. If `X-Session-Created-By` was `web2`, stop `web2` instead, then start it again so it rejoins.

The load balancer has no sticky cookie and no `ip_hash`. Each request goes to the next healthy server. Adding a third server is another container of the same image, with `SESSION_STORE=redis` and `SERVER_NAME=web3`, plus one line in the upstream:

```nginx
server web3:8080 max_fails=1 fail_timeout=5s;
```

A session created on `web1` is a Redis key. `web3` reads it on the first request it receives. Nothing is copied onto the new process.

### In-memory sessions

A map inside one web process is the failure mode this configuration replaces. The map is still in the server, used when `SESSION_STORE=memory`. `nginx/nginx.sticky.conf` pins this machine to one web server with `ip_hash`, which is what that map needs in order to survive a second request. `docker-compose.sticky.yml` selects both. `docker compose up` does not. It uses Redis and `nginx/nginx.conf`.

```powershell
docker compose -f docker-compose.yml -f docker-compose.sticky.yml up --build
```

Sign in again. The previous cookie names a Redis id, and this process has an empty map. The page shows `Store: memory`. Refresh a few times. `X-Server-Id` stays on one server, and `X-Session-Created-By` matches it. Stop that server. The container name is the server id:

```powershell
docker compose stop web1
```

Reload the site, or send the cookie again. `X-Session` is `MISS`. The other server is answering, and its map never held this sign-in. The first request after the stop can take about a second while the load balancer gives up on the stopped process. Start that server when you want it back, then return to the Redis configuration:

```powershell
docker compose start web1
docker compose up --build
```

Sign in again. Refresh. `X-Server-Id` can change, `X-Session` stays `HIT`, and `Store` is `redis`.

## CDN

The HTML document is still the web tier, at port `8080`. That document decides where the static files come from. It asks the edge at port `8081`. If the edge does not answer, it loads the same paths from the origin at port `8082`. JS imports stay relative to whichever host served the entry script, so a fallback does not keep requesting the edge.

The origin is the stand-in for object storage. It stores the built JS and CSS under `/assets` and images under `/images`. The logo is `/images/logo.png`. Profile photo uploads land in that same image store in a later step. The origin sends `Cache-Control: public, max-age=30` and `X-Origin: origin`.

The edge is nginx `proxy_cache` in front of the origin. The cache key is the method plus the request URI, query string included. A stored 200 lives for the origin's 30 second `max-age`. The edge adds `X-Cache-Status`. The zone holds at most 64mb, and nginx removes the least recently used file when it is full. The origin still has the file.

The page logo is one GET of `logo.png?v=1`, with the browser cache skipped, so the status you see is the edge's. The first GET is a miss. Load again and it is a hit. Change the version and the new URL is a miss.

```powershell
curl.exe -sI "http://localhost:8081/images/logo.png?v=1"
curl.exe -sI "http://localhost:8081/images/logo.png?v=1"
curl.exe -sI "http://localhost:8081/images/logo.png?v=2"
```

The first response has `X-Cache-Status: MISS` and `X-Origin: origin`. The second has `X-Cache-Status: HIT`. `v=2` is a miss again. `curl.exe -sI` sends HEAD. The page sends GET. The method is part of the cache key, so those curls and the logo on the page are separate entries. Wait 30 seconds and request `v=1` again: `X-Cache-Status` is `EXPIRED`, the edge fetches a new copy, and the request after that is `HIT`. The edge log line for each request is `cache=MISS`, `cache=HIT`, or `cache=EXPIRED`:

```powershell
docker compose logs edge --tail 20
```

A hit does not call the origin. After the two `v=1` requests above, the origin log has one `logo.png?v=1` line, from the miss. The unversioned `logo.png` lines are health checks:

```powershell
docker compose logs origin --tail 20
```

The edge health check requests `/images/logo.png` with no query string, so it does not fill the `?v=1` entry.

Directly from the origin there is no edge status:

```powershell
curl.exe -sI "http://localhost:8082/images/logo.png?v=1"
```

`X-Origin` is `origin`, `Cache-Control` is `public, max-age=30`, and there is no `X-Cache-Status`.

JS and CSS take the same path. After a reload, the document requests under port `8081` in the browser's network panel carry `X-Cache-Status`. The browser may also keep those files for 30 seconds because of `max-age`. The logo widget asks the edge on every load so the hit and the miss stay visible. `http://localhost:8080/assets/` and `http://localhost:8080/images/` are not where the files live. Those paths answer `404` from the web tier.

Stop the edge and reload the site:

```powershell
docker compose stop edge
```

The page still loads. The logo block says the file host is `origin`, and `X-Cache-Status` is `none`. Start the edge and reload. The file host is `edge` again.

```powershell
docker compose start edge
```

A fresh copy can still be a hit after the origin is stopped. Warm the URL, stop the origin, and request it again before the 30 seconds run out:

```powershell
curl.exe -sI "http://localhost:8081/images/logo.png?v=1"
curl.exe -sI "http://localhost:8081/images/logo.png?v=1"
docker compose stop origin
curl.exe -sI "http://localhost:8081/images/logo.png?v=1"
curl.exe -sI "http://localhost:8081/images/logo.png?v=9"
docker compose start origin
```

The third `v=1` response is `HIT`. `v=9` is `504` with `X-Cache-Status: MISS`. The edge has nothing stored for it, and it gives up on the origin after about a second. After the stored `v=1` copy expires, the edge tries the origin again. That request is `504` with `X-Cache-Status: EXPIRED` until the origin is back.

The edge cache is the container's disk. Stopping the edge leaves those files in place, so starting it again can still answer a hit until the TTL has passed. `docker compose down` removes the container, and the next start is a miss.

## Read-through cache

`GET /api/users/:id` looks in Redis before it touches a database. The key is `user:12` for John Smith. A miss runs the same read as before: the replica, or the primary if the replica is down. The API then stores that JSON for 60 seconds. The next request for that id is a hit, and that request does not open a database connection.

The user list is not cached. `GET /api/users` still reads the replica on every call.

```powershell
curl.exe -sI http://localhost:8080/api/users/12
curl.exe -sI http://localhost:8080/api/users/12
```

The first response has `X-Cache: MISS` and `X-Db-Role: replica`. The second has `X-Cache: HIT` and no `X-Db-Role`. `X-Server-Id` can still change between the two, because `web1` and `web2` share the one Redis.

The stored copy and its remaining life:

```powershell
docker compose exec redis redis-cli GET user:12
docker compose exec redis redis-cli TTL user:12
```

`TTL` is a number of seconds at or under 60. After it reaches 0 the key is gone, and the next profile read is a miss again.

A hit leaves the replica idle. Warm the key with the two requests above, then stop the replica and request the profile again:

```powershell
docker compose stop postgres-replica
curl.exe -sI http://localhost:8080/api/users/12
```

`X-Cache` stays `HIT`. There is no `X-Db-Fallback`, because the replica was not asked. Start it again when you want misses to use it:

```powershell
docker compose start postgres-replica
```

Redis holds at most 32mb. The policy is `allkeys-lru`: once that limit is reached, Redis removes the least recently used key to make room. Five profiles will not fill it. The setting is on the service:

```powershell
docker compose exec redis redis-cli CONFIG GET maxmemory
docker compose exec redis redis-cli CONFIG GET maxmemory-policy
```

`maxmemory` is `33554432`. `maxmemory-policy` is `allkeys-lru`.

## After an edit or a delete

Edit John Smith from http://localhost:8080/users/12. Change the first name and save. The `PUT` runs on the primary (`X-Db-Role: primary`) and deletes `user:12` from Redis. The page waits until the replica has the new row, then loads the profile through the cache. That load is a miss. The line under the name says `X-Cache: MISS`. Reload the profile and it says `X-Cache: HIT` with the new name.

The same sequence with curl, after a save from the page or with a `PUT` of your own:

```powershell
curl.exe -sI http://localhost:8080/api/users/12
curl.exe -sI http://localhost:8080/api/users/12
```

Miss, then hit. `docker compose exec redis redis-cli GET user:12` prints the new JSON. Put the name back with the same `PUT` and `"firstName":"John"`, or reset both database volumes with `docker compose down -v`.

Delete is on the edit form and also deletes the Redis key, so a deleted user is not served from the cache. The key is `user:` plus the id. A miss for an unknown id is not stored: the next request for that id asks the database again.

Add a user from the list page. The new id is chosen on the primary. The profile URL misses the cache, reads the replica, and stores the new row.

## When Redis stops

The profile still loads. The cache is a copy, and the row is in PostgreSQL.

```powershell
docker compose stop redis
curl.exe -sI http://localhost:8080/api/users/12
```

`X-Cache` is `MISS` and `X-Db-Role` is `replica` (or `primary` with `X-Db-Fallback: replica` if the replica is stopped too). The site still lists and edits users. An edit while Redis is stopped still commits on the primary. There is no key to delete until Redis is back, and a stopped Redis kept nothing: the service has no snapshot and no volume.

```powershell
docker compose start redis
```

The next profile read is a miss that fills the cache. The one after that is a hit.

Sign-in does not have that fallback. `GET /api/session` and `POST /api/session` return `503` and `{ "error": "Session store is unavailable" }` while Redis is stopped. The session is the record of who is signed in, and Redis is the only copy. Starting Redis again gives an empty session store. This service has no snapshot and no volume, so the old key is gone and the next session read is `X-Session: MISS`.

Stopping `web1` still leaves the site on `web2`, including a session that was created on `web1`. Stopping `lb` takes the site down, because nothing else publishes port `8080`.

## Writes on the primary, reads on the replica

The primary accepts `POST`, `PUT`, and `DELETE`. `GET /api/users` uses the replica. `GET /api/users/:id` uses the replica only on a cache miss. Streaming replication copies the primary's write-ahead log to the replica, which applies it and serves the new row. The copy is asynchronous: a read can still show the previous row for a moment after a write. On this machine that gap is usually a fraction of a second. The profile page checks the replica before it stores the new profile in Redis, so the cached copy is the updated row.

The primary shows the replica connection:

```powershell
docker compose exec postgres-primary psql -U directory -d directory -c "SELECT application_name, state, sync_state FROM pg_stat_replication;"
```

`application_name` is `postgres-replica`, `state` is `streaming`, and `sync_state` is `async`.

There is one primary and one replica. The app does not write to both, and it does not do circular replication.

## When the replica stops

Cache misses are supposed to keep working. With Redis empty, or after a miss, stop the replica and request the user again:

```powershell
docker compose exec redis redis-cli DEL user:12
docker compose stop postgres-replica
curl.exe -sI http://localhost:8080/api/users/12
```

`X-Cache` is `MISS`, `X-Db-Role` is `primary`, and `X-Db-Fallback` is `replica`. The page says the replica is unavailable. The first read after the stop can take about a second: that is the read pool giving up on the replica before it uses the primary. That response is stored in Redis, so the next profile load is a hit. The site still lists and edits users. Those writes sit on the primary, and the replication slot holds the log until the replica is back.

```powershell
docker compose start postgres-replica
```

The replica uses the data volume it already has and streams what it missed. It does not clone again. After it is accepting connections, a profile miss has `X-Db-Role: replica` again. Don't leave the replica stopped across a long stretch of writes. The slot keeps the primary's log until the replica has applied it.

## When the primary stops

A replica can be promoted so it accepts writes. This drill does that promotion and then stops. It does not teach the web tier a new write address. Multi-primary stays out.

From the repo root:

```powershell
.\scripts\promote-replica.ps1 -Yes
```

The script prints `pg_is_in_recovery()` (`t` means replica), stops `postgres-primary`, and runs `pg_promote()` on `postgres-replica`. The flag flips to `f`. That server is now a primary and will not follow the old one again.

Profile misses and the user list still use `postgres-replica`, so the site keeps loading. A cached profile is served from Redis. Writes still use `postgres-primary`, which is stopped, so an edit returns `503` and `{ "error": "Primary is unavailable" }`. Rebuild the pair (this deletes both database volumes and the cache):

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

`/health` reads those caps from the container that answered. It does not query Redis or either database. Raising `cpus` or `memory` makes one box bigger. A second server is the other direction. Two capped servers, a replica for reads, and a cache for repeated profile reads, are the capacity this step adds.

`docker stats --no-stream` prints each web container’s memory cap in the `LIMIT` column.

## Why this stays on SQL, and why the cache is a copy

A user, one address, and zero or more phone numbers are related rows with a fixed shape. The profile response is a join. The table is small, and nothing about it is a blob, a document, or a latency-critical key lookup. A relational database is the ordinary choice here. The primary and the replica are that same database, split so reads can scale and a dead replica is not a dead site.

Redis stores one profile response for 60 seconds, or until the key is the least recently used key in a full 32mb cache, or until an edit or delete removes it. PostgreSQL still holds the users, addresses, and phone numbers. The next miss loads the row from the database and fills the cache again. A session key in the same Redis is a different kind of record: it is the sign-in, it lasts one hour, and a stopped Redis means sign-in returns 503. Sharding comes in a later step.

## Architecture

A browser resolves `localhost` and sends the page request to nginx on port `8080`. nginx forwards that request to `web1` or `web2`, with no sticky session. That process serves the HTML and the JSON API. The HTML then asks the edge for JS, CSS, and images. The edge serves a stored copy or fetches the file from the origin and stores it for 30 seconds. If the edge does not answer, the browser asks the origin for the same path. A profile read checks Redis. A hit returns the stored JSON. A miss uses `postgres-replica`, unless that connection fails, in which case the same query runs on the primary, and the result is stored for 60 seconds. A write uses `postgres-primary`, and an update or delete removes the profile key. Sign-in writes a `session:` key in the same Redis and sets the `sid` cookie. The next request reads that key on whichever web server receives it. The primary streams its write-ahead log to the replica. The user list always uses the replica path and is not stored in Redis.

```mermaid
flowchart LR
  browser[Browser]
  lb["nginx :8080"]
  edge["edge :8081"]
  origin["origin :8082"]
  web1["web1, 0.50 CPU, 128 MB"]
  web2["web2, 0.50 CPU, 128 MB"]
  redis[("Redis, profiles and sessions")]
  primary[("postgres-primary")]
  replica[("postgres-replica")]

  browser --> lb
  browser -->|JS, CSS, images| edge
  browser -->|edge down| origin
  edge --> origin
  lb --> web1
  lb --> web2
  web1 --> redis
  web2 --> redis
  web1 -->|writes| primary
  web2 -->|writes| primary
  web1 -->|miss or list| replica
  web2 -->|miss or list| replica
  primary -->|WAL| replica
```

`nginx/nginx.conf` is the public entry for the site. It does not pin a client to a web server. `nginx/nginx.sticky.conf` is the `ip_hash` drill, mounted only through `docker-compose.sticky.yml`. `edge/nginx.conf` is the CDN cache. `origin/nginx.conf` is the file server. `server/src/index.js` handles a request that reaches a web server in this order:

1. Set `X-Server-Id` to this container’s `SERVER_NAME`.
2. `GET /health` returns that name, the process RSS, and the container CPU and memory limits.
3. `GET /api/session` reads the `sid` cookie and loads that session from Redis, or from this process when `SESSION_STORE=memory`. `X-Session` is `HIT` or `MISS`. A hit also sets `X-Session-Created-By`.
4. `POST /api/session` checks the user on the replica, stores a new session, and sets the cookie. `DELETE /api/session` removes the session and clears the cookie.
5. `GET /api/users` reads the replica and returns JSON. `X-Db-Role` is `replica`, or `primary` with `X-Db-Fallback: replica` when the replica did not answer.
6. `GET /api/users/:id` checks Redis. A hit returns the stored profile with `X-Cache: HIT`. A miss reads the replica, or the primary when the replica did not answer, stores the user for 60 seconds, and returns it with `X-Cache: MISS`.
7. `POST /api/users`, `PUT /api/users/:id`, and `DELETE /api/users/:id` write the primary. `X-Db-Role` is `primary`. The update and the delete also remove that user's profile key. They leave session keys in place until the hour is up.
8. A file that is still on this server (`index.html`, the favicon) is returned as that file.
9. `/assets` and `/images` answer `404`. Those files are on the origin.
10. Any other non-API path gets `index.html`. The React router then renders the list or a profile. A direct visit to `/users/12` works because of this.

The image build compiles the React app once. The web image keeps `index.html` and the favicon and runs the API. The origin image keeps the JS, CSS, and images. `web1` and `web2` run the web image. Each opens a pool to `DATABASE_WRITE_URL`, a pool to `DATABASE_READ_URL`, and a client to `REDIS_URL`. Schema and seed belong to the primary, in `db/schema.sql` and `db/seed.sql`, which Postgres runs only when the primary volume is empty. `db/primary-init.sh` creates the `replicator` role on that same first start. `db/replica-entrypoint.sh` clones the primary into the replica volume if that volume is empty, then starts Postgres as a hot standby.

## API

Every response includes `X-Server-Id: web1` or `X-Server-Id: web2`. API responses that used a database include `X-Db-Role`. Profile reads include `X-Cache`. Session responses include `X-Session-Store` and `X-Session`.

| Method and path | Where it reads or writes | Result |
| --- | --- | --- |
| `GET /health` | neither | The answering server’s name, process RSS, and CPU and memory limits |
| `GET /api/session` | Redis, or this process in the sticky drill | The current sign-in, or `{ "signedIn": false }` with `X-Session: MISS` |
| `POST /api/session` | replica, then Redis | `201` and the new session. The `sid` cookie is set. Unknown user is `404` |
| `DELETE /api/session` | Redis | `204`. The session key is removed and the cookie is cleared |
| `GET /api/users` | replica | Every user, ordered by last name, then first name |
| `GET /api/users/12` | Redis, then the replica on a miss | One user. `X-Cache` is `HIT` or `MISS` |
| `GET /api/users/999` | Redis, then the replica on a miss | `404` and `{ "error": "User not found" }`. A missing user is not stored |
| `GET /api/users/abc` | neither | `400` and `{ "error": "User id must be a number" }` |
| `POST /api/users` | primary | `201` and the created user. The id is assigned on the primary |
| `PUT /api/users/12` | primary, then Redis `DEL` | The updated user. The cached profile is removed |
| `DELETE /api/users/12` | primary, then Redis `DEL` | `204` and an empty body. The cached profile is removed |

`POST /api/session` takes `{ "userId": 12 }`. A missing user id, or a user id that is not a positive integer, returns `400`.

`POST` and `PUT` for a user take a JSON body:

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

The application role is `directory` with password `directory`. The replica connects as `replicator` with password `replicator`. Redis has no password. All of these are only for this local Compose network. Redis and both Postgres services are unreachable from the host.

## Layout

| Path | Role |
| --- | --- |
| `client/` | React + Vite source. The image build emits the HTML for the web tier and the JS, CSS, and images for the origin |
| `client/public/images/logo.png` | The logo the edge caches. The version query is added in the page |
| `client/src/SessionBar.jsx` | The signed-in line, and sign-out |
| `server/src/index.js` | The HTTP server, `X-Server-Id`, `X-Db-Role`, `X-Cache`, `X-Session`, and the user and session routes |
| `server/src/sessions.js` | Session id, cookie, Redis key, and the in-memory map used by the sticky drill |
| `server/src/cache.js` | Read-through Redis cache, 60 second TTL, and invalidation |
| `server/src/db.js` | Reads, writes, and replica fallback |
| `server/src/userInput.js` | Checks a create or update body |
| `nginx/nginx.conf` | The load balancer. Port 8080 on the host, web servers on the Compose network, no sticky session |
| `nginx/nginx.sticky.conf` | The same balancer with `ip_hash`, for the in-memory drill |
| `edge/nginx.conf` | The CDN edge. `proxy_cache`, 30 second TTL from the origin, `X-Cache-Status` |
| `origin/nginx.conf` | The origin file server. `Cache-Control` and `X-Origin` |
| `db/schema.sql` | Tables, applied when the primary volume is first created |
| `db/seed.sql` | The five users, applied with the schema |
| `db/primary-init.sh` | Replication role and `pg_hba.conf` line, applied with the schema |
| `db/replica-entrypoint.sh` | Clone the primary, then run as a hot standby |
| `scripts/promote-replica.ps1` | Stop the primary and promote the replica |
| `Dockerfile` | Multi-stage image. `web` serves HTML and the API. `origin` serves the built assets and images. `web1` and `web2` run `web` |
| `docker-compose.yml` | `lb` on `8080`, `edge` on `8081`, `origin` on `8082`, `web1` and `web2` with a CPU and memory cap and no host port, Redis sessions, and a primary and replica with no published port |
| `docker-compose.sticky.yml` | Override for the drill: `SESSION_STORE=memory` and the sticky nginx config |
| `DESIGN.md` | Later steps in the chapter |
