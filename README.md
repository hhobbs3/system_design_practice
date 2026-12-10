# Directory

A user directory in two sites, East and West. A router on port `8080` is the stand-in for geoDNS: `X-Region` or the region control picks a site, and a site that does not answer is skipped for the other one. Each site has a load balancer, two web servers, Redis, a PostgreSQL primary, and a replica. Both sites run the image tag `directory-web:step11`. A user write is stored on that site's primary and copied to the other site after about two seconds. Sign-in stays in the site's Redis. JS, CSS, and images sit on one origin. The browser loads them from an edge that keeps each object for 30 seconds. A profile photo is stored on that origin by the web server, and a worker resizes it from a RabbitMQ job. The API and the worker write JSON logs. Grafana on port `3000` shows the request rate, the cache hit ratio, the queue depth, signed-in users, and failed requests.

This is step 10 of a local walkthrough of Chapter 1 in *System Design Interview* by Alex Xu (ByteByteGo). The full sequence, from a single server through replication, cache, a CDN, a stateless web tier, and sharding, is in [DESIGN.md](DESIGN.md).

## Run

[Docker Desktop](https://www.docker.com/products/docker-desktop/) has to be running. If the previous single stack is still up, stop it first so ports `8080`, `8081`, and `8082` are free:

```powershell
docker compose -p system_design down
```

Start both sites and the public tier:

```powershell
.\scripts\up.ps1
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
| RabbitMQ management | http://localhost:15672 |
| Grafana | http://localhost:3000 |
| Prometheus targets | http://localhost:9090/targets |

The script creates a shared network, builds `directory-web:step11` in the east project, starts west on that same tag, then starts the router, the edge, the origin, RabbitMQ, one worker, and the metrics stack. `docker compose ps` shows `router`, `edge`, `origin`, `rabbitmq`, `worker`, `router-exporter`, `loki`, `promtail`, `prometheus`, and `grafana`. The site projects are separate:

```powershell
$env:SITE = 'east'; $env:PEER = 'west'
docker compose -p east -f sites/docker-compose.yml ps
$env:SITE = 'west'; $env:PEER = 'east'
docker compose -p west -f sites/docker-compose.yml ps
```

Each site list shows `lb`, `web1`, `web2`, `sync`, `redis`, `postgres-primary`, `postgres-replica`, `nginx-exporter`, `redis-exporter`, `postgres-exporter`, and `postgres-replica-exporter`. Nothing in a site publishes a host port. `router` publishes `8080`. `edge` publishes `8081`. `origin` publishes `8082`. Grafana publishes `3000`. Prometheus publishes `9090`. East and west join the network `directory_backbone` under the names `east-lb` and `west-lb`. Each web server also joins that network as `east-web1`, `east-web2`, `west-web1`, or `west-web2`, which is how Prometheus scrapes `/metrics`. Startup lines are JSON: `"msg":"web server listening"`, `"msg":"connected to postgres"`, and `"msg":"connected to redis"`, with `site` set.

The home page has East and West controls. They set a `region` cookie and reload. The status line shows `X-Site` for the site that answered and the region that was requested. The logo block shows which host served the file. A profile shows `X-Cache`. Reload the page and `X-Server-Id` changes between `web1` and `web2` inside the site you picked. `X-Site` stays put.

Site commands in the rest of this file use east. Set the pair once in that shell, then run the `docker compose -p east` lines:

```powershell
$env:SITE = 'east'
$env:PEER = 'west'
```

West is the same file with the names swapped. `docker compose` with no `-f`, from the repo root, is the router project: edge, origin, and router.

Stop everything with `.\scripts\down.ps1`. That leaves each site's database volumes. Redis has no volume, and the edge cache is only the container's disk, so the profile cache, the sessions, and the edge cache disappear with their containers. The origin files are in the origin image. `.\scripts\down.ps1 -Volumes` also deletes the database volumes. The next start runs `db/schema.sql` and `db/seed.sql` on each primary and clones that into that site's replica.

After a code change, run `.\scripts\up.ps1` again. East rebuilds `directory-web:step11`, and west and the worker run that tag. The edge uses the stock nginx image and `edge/nginx.conf`. Each site's load balancer uses `nginx/nginx.conf`. The router uses `router/nginx.conf`. RabbitMQ uses the management image and `rabbitmq/enabled_plugins`, which turns on the Prometheus plugin. The origin image is rebuilt with the public project. Grafana, Prometheus, Loki, and Promtail use the files under `observability/`.

## Logs, metrics, and automation

The API and the worker write one JSON object per line to stdout. A request line carries `requestId`, `serverId`, `site`, `method`, `path`, `status`, and `latencyMs`. The response header `X-Request-Id` is that same id. Promtail reads container logs from the Docker socket and pushes them to Loki. Grafana queries Loki and Prometheus. Open http://localhost:3000 and the Directory dashboard is the home page. The login form is optional. The admin user is `directory` / `directory`.

Prometheus scrapes every 5 seconds. The targets page is http://localhost:9090/targets. The jobs are `api` (each web server's `/metrics`), `nginx` (stub status on each site load balancer and on the router), `postgres` (primary and replica on each site), `redis` (each site), and `rabbitmq` plus `rabbitmq-queues`. A stopped site shows its targets down. Starting the site brings them back.

Request lines and the request rate cover pages and `/api`. `/health` and `/metrics` stay out of both, because the load balancer calls `/health` every few seconds and Prometheus calls `/metrics` on the same interval.

A missing user is a failed request. The status is `404`. `X-Server-Id` is the process that answered.

```powershell
curl.exe -s -D - -H "X-Region: east" http://localhost:8080/api/users/99999
```

Give Loki a few seconds. The **Failed requests** panel lists the line. Grafana Explore, with the Loki data source, uses the same filter:

```
{service=~"web1|web2"} | json | path="/api/users/99999"
```

The line has `"status":404` and `"serverId"` of `web1` or `web2`. That value matches `X-Server-Id` and `X-Request-Id` on the response.

Reload http://localhost:8080/users/12 a few times. The first profile read is a cache miss and the next ones are hits. **Cache hit ratio** is hits divided by lookups over the last minute, so it climbs as you reload. **Request rate** is those calls per second, split by site. One server's registry is also on the API:

```powershell
curl.exe -s -H "X-Region: east" http://localhost:8080/metrics
```

`directory_http_requests_total` and `directory_cache_lookups_total` are that process. `directory_sessions` is every session key in the site store, so `web1` and `web2` report the same number and the panel keeps the max per site. `process_resident_memory_bytes` is the API process. The tier panels use `pg_up`, `redis_memory_used_bytes`, and `nginx_connections_active`.

Sign in on a profile. **Signed-in users** for that site becomes 1 on the next scrape. Sign out and it returns to 0. The in-memory session drill keeps a separate map in each process. The panel still takes the max per site, which is the busier of those two maps.

**Queue depth** is `photo-jobs`. Upload a photo and, during the worker's two second wait, the unacked series is 1. Stop the worker, upload again, and the ready series stays at 1 until the worker is started. The RabbitMQ drill in the next section is the same queue.

`.github/workflows/smoke.yml` builds `directory-web:step11` and requests `GET /api/users/12` on every push and pull request. The job uses `ci/docker-compose.yml`: one Postgres with the schema and seed, one Redis, and one web server. East, West, RabbitMQ, and the edge stay on this machine. Both sites here run that same image tag. The action result is on the push. Deploy stays on this machine, where both sites run that tag.

## Message queue

A profile photo is not resized inside the upload request. The web server stores the original on the origin, publishes one job, and returns. A worker consumes the job, writes a 256×256 JPEG back to the origin, and tells that site the photo is ready. The profile page says "Processing" until the status changes. RabbitMQ is the queue. The web servers and the workers are separate containers, so either side can be stopped or scaled on its own.

RabbitMQ is in the public project, on the backbone network with the origin. The management UI is http://localhost:15672. Sign in as `directory` / `directory`. The queue is `photo-jobs` on the `/` vhost: http://localhost:15672/#/queues/%2F/photo-jobs. AMQP is not published on the host. Each web server joins the backbone so it can PUT the original and publish the job. It still has no host port. The worker is `directory-web:step11` with the command `node src/worker.js`. The stack starts one worker. A message stays in the queue until a worker acknowledges it.

`POST /api/users/12/photo` takes the file as the body. `Content-Type` is `image/jpeg`, `image/png`, or `image/webp`. The limit is 5 MB. The API publishes `{ userId, site, originalPath, resizedPath }` first. If the broker does not confirm the job, the response is `503` and the user row is unchanged. It then PUTs the bytes to the origin at `/images/photos/12/original.jpg` (`.png` or `.webp` for the other two types). The PUT sends `X-Origin-Token: directory-origin`. A PUT without that token is `403`. A GET of the same path needs no token. The API stores `photo.status` as `processing` on that site's primary, through the same outbox as any other user write. The response is `202` and the user JSON. `photo.resizedPath` is null until the job finishes. `photo` is null when the user has no photo. The worker waits before it reads the original, so the PUT has finished.

The worker holds the message unacknowledged for two seconds, which is long enough to see it in the management UI, then reads the original, resizes it to cover 256×256, and PUTs `/images/photos/12/resized.jpg`. It POSTs to that site's load balancer at `/internal/photos/12/ready`. The public router does not forward `/internal/`. The site sets `photo.status` to `ready`, stores that profile in Redis, and the outbox copies the row to the other site about two seconds later. The resized file lives on the one shared origin, so both sites request the same URL once the copied row says `ready`.

The profile page polls `GET /api/users/12` while the status is `processing`. When it is `ready`, the page loads `resized.jpg` from the edge, or from the origin if the edge is stopped. The query `v` is the user's `updatedAt`, so a replacement is a different object at the edge.

On the profile page, choose a JPEG, PNG, or WebP and use **Upload photo**. The same call from the shell, with a one-pixel PNG written into a temp file:

```powershell
[IO.File]::WriteAllBytes("$env:TEMP\directory-photo.png", [Convert]::FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABFTkSuQmCC"))
curl.exe -s -D - -H "X-Region: east" -H "Content-Type: image/png" --data-binary "@$env:TEMP\directory-photo.png" http://localhost:8080/api/users/12/photo
```

The status line is `HTTP/1.1 202 Accepted`, `X-Site: east`, and `X-Db-Role: primary`. The JSON has `"photo": { "status": "processing", ... "resizedPath": null }`. The east web log is JSON with `"msg":"published photo job"` and `"userId":12`. Open the queue in the management UI during the two second wait and the message is unacknowledged. Then:

```powershell
curl.exe -s -H "X-Region: east" http://localhost:8080/api/users/12
curl.exe -sI "http://localhost:8081/images/photos/12/resized.jpg?v=1"
```

The user JSON has `"status": "ready"` and a `resizedPath`. The image response is `200`, `Content-Type: image/jpeg`, and `X-Cache-Status: MISS` the first time. A PUT to the origin without the token is rejected and stores nothing:

```powershell
curl.exe -s -D - -o NUL -X PUT -H "Content-Type: image/png" --data-binary "@$env:TEMP\directory-photo.png" http://localhost:8082/images/photos/12/original.png
```

That response is `403`.

Stop the worker, upload for a second user, and the job waits in the queue. `messages_ready` on `photo-jobs` is at least 1. The profile stays on "Processing". Start the worker and the job finishes. The page updates without a reload.

```powershell
docker compose -p directory -f docker-compose.yml stop worker
curl.exe -s -D - -H "X-Region: east" -H "Content-Type: image/png" --data-binary "@$env:TEMP\directory-photo.png" http://localhost:8080/api/users/3/photo
curl.exe -s -u directory:directory http://localhost:15672/api/queues/%2F/photo-jobs
docker compose -p directory -f docker-compose.yml start worker
```

The Ada Okonkwo profile, http://localhost:8080/users/3, shows the resized image after the worker logs `"msg":"resized photo"` with `"userId":3`. Give it a few seconds. The queue API's `messages_ready` goes back to 0.

Scale the worker to two containers. Each job is delivered to one of them. Upload two photos and the log lines come from two containers:

```powershell
docker compose -p directory -f docker-compose.yml up -d --scale worker=2
curl.exe -s -o NUL -D - -H "X-Region: east" -H "Content-Type: image/png" --data-binary "@$env:TEMP\directory-photo.png" http://localhost:8080/api/users/7/photo
curl.exe -s -o NUL -D - -H "X-Region: east" -H "Content-Type: image/png" --data-binary "@$env:TEMP\directory-photo.png" http://localhost:8080/api/users/18/photo
docker compose -p directory -f docker-compose.yml logs worker --tail 20
```

The two `"msg":"resized photo"` lines are prefixed with different worker container names, and each JSON object has its own `serverId`. Return to one worker when you are done:

```powershell
docker compose -p directory -f docker-compose.yml up -d --scale worker=1
```

Stop RabbitMQ and the rest of the site still serves. The upload returns `503` and `{ "error": "Queue is unavailable" }`. Start it again before the next photo. The worker reconnects on its own.

```powershell
docker compose -p directory -f docker-compose.yml stop rabbitmq
curl.exe -s -D - -H "X-Region: east" -H "Content-Type: image/png" --data-binary "@$env:TEMP\directory-photo.png" http://localhost:8080/api/users/24/photo
docker compose -p directory -f docker-compose.yml start rabbitmq
```

The photo row is copied to the other site with the user, on the same two second lag as any other write. The file is not in that copy. After the worker has finished and the lag has passed, a West read of user 12 includes `"status": "ready"` and `"originSite": "east"` if East took the upload.

Uploaded objects live on the origin container's disk. `.\scripts\down.ps1` removes that container, and the next start has the logo again and no photos. RabbitMQ has no volume, so the queue is empty after a down as well. Database volumes are unchanged.

## Data centers

The router is the traffic director. It is not anycast and it is not a managed DNS network. `X-Region: east` or `X-Region: west` selects the site. The region control in the page sets a cookie named `region` to the same values. A request with neither goes to East. The response header `X-Region-Requested` is that choice. `X-Site` is the site that actually answered. Those two match while both sites are up.

```powershell
curl.exe -sI -H "X-Region: east" http://localhost:8080/health
curl.exe -sI -H "X-Region: west" http://localhost:8080/health
```

The first response has `X-Site: east` and `X-Region-Requested: east`. The second has `X-Site: west` and `X-Region-Requested: west`. `X-Server-Id` is `web1` or `web2` inside that site. Choose West in the page and the status line shows the same pair.

Stop the West stack. The router sends a West request to East and sets `X-Region-Failover: 1`. The page says West did not accept the request.

```powershell
$env:SITE = 'west'; $env:PEER = 'east'
docker compose -p west -f sites/docker-compose.yml stop
curl.exe -sI -H "X-Region: west" http://localhost:8080/health
```

`X-Site` is `east`. `X-Region-Requested` is `west`. `X-Region-Failover` is `1`. The first request after the stop can take about a second while the router gives up on `west-lb`. Start West again when you want it back. Give DNS a few seconds, then the same curl is `X-Site: west` with no failover header.

```powershell
docker compose -p west -f sites/docker-compose.yml start
```

Set `$env:SITE` and `$env:PEER` back to east and west before the east commands below.

A write stays on the site that took it, in that primary and in an `outbox` row in the same transaction. That site's `sync` container waits two seconds, then POSTs the row to the other site's load balancer at `/internal/replicate`. The public router does not forward `/internal/`. The receiving site applies the row on its primary, stores the profile in its Redis, and does not copy the row back. `originSite` on the user stays the site that wrote it. If both sites change the same id, the later `updatedAt` wins. The id sequence is per primary, so two creates at the same moment can pick the same id. That collision is the synchronization problem this step is here to show.

Create a user on East, then read them on West before the copy and after it. The body below is the minimum the API accepts.

```powershell
$env:SITE = 'east'; $env:PEER = 'west'
Set-Content -Path $env:TEMP\directory-user.json -Value '{"firstName":"Nora","lastName":"Bell","address":{"streetAddress":"1 Main","city":"Boston","state":"MA","postalCode":2108},"phoneNumbers":[]}' -Encoding ascii
curl.exe -s -D - -H "X-Region: east" -H "Content-Type: application/json" --data-binary "@$env:TEMP\directory-user.json" http://localhost:8080/api/users
curl.exe -s -D - -H "X-Region: west" -H "X-Cache-Bypass: 1" http://localhost:8080/api/users/25
Start-Sleep -Seconds 3
curl.exe -s -D - -H "X-Region: west" http://localhost:8080/api/users/25
```

The POST is `201` and `X-Site: east`. The id is `25` when both databases still have the five seed users, whose highest id is 24. The immediate West read is `404`. Three seconds later the West read is `200`, `X-Site: west`, and the JSON has `"originSite": "east"`. The West page for that id says "Written on east." The East sync log is the copy:

```powershell
docker compose -p east -f sites/docker-compose.yml logs sync --tail 20
```

The line is JSON with `"msg":"copied write"`, `"op":"upsert"`, and `"userId":25`. The same wait applies to an edit or a delete. West's user list can trail the profile by a moment, because the list reads the replica and the profile can be served from the Redis entry written when the copy was applied.

## Stateless web tier

Sign in on a profile, for example http://localhost:8080/users/12. There is no password. This step is about where the session lives: a random id in the browser, and the session record in a store every web server can read.

`POST /api/session` with `{ "userId": 12 }` checks that the user exists, then creates the session. The response sets a cookie named `sid-east` or `sid-west`, matching the site that handled sign-in. The value is 16 random bytes, hex encoded. That site's Redis stores JSON at `session:` plus that id: the user id, and the name of the web server that created it (`createdBy`). The key and the cookie both last one hour. The cookie is `HttpOnly` and `SameSite=Lax`. The site is HTTP on localhost, so it is not marked `Secure`. The POST body includes `sessionId`, which is the same value as the cookie. That field is how you find the Redis key. The page does not print it. Switching region does not send this cookie to the other site, and it does not clear it. Sign in again on the other site if you want a session there. The examples below stay on East, so the cookie name is `sid-east`.

`GET /api/session` is what the page calls on each load. A known id is `X-Session: HIT`. `X-Session-Created-By` is the server that handled sign-in. `X-Server-Id` is the server that handled this request. Those two names can differ, and the session still loads. No cookie, or an id the store does not have, is `X-Session: MISS` and `{ "signedIn": false }`. A dead cookie is cleared. `X-Session-Store` is `redis`.

```powershell
Set-Content -Path $env:TEMP\directory-session.json -Value '{"userId":12}' -Encoding ascii
curl.exe -s -D - -c $env:TEMP\directory-session.txt -H "Content-Type: application/json" --data-binary "@$env:TEMP\directory-session.json" http://localhost:8080/api/session
curl.exe -sI -b $env:TEMP\directory-session.txt http://localhost:8080/api/session
curl.exe -sI -b $env:TEMP\directory-session.txt http://localhost:8080/api/session
```

The body is a file so curl receives the JSON bytes as they are. The POST response is `201`, with `X-Session: HIT` and `X-Session-Created-By` set to whichever server accepted the sign-in. The body has `sessionId`. The two GET responses are `X-Session: HIT`. `X-Session-Created-By` stays the same. `X-Server-Id` is whichever server the load balancer chose, and it can change between the two curls. The Redis key:

```powershell
docker compose -p east -f sites/docker-compose.yml exec redis redis-cli GET session:<sessionId>
docker compose -p east -f sites/docker-compose.yml exec redis redis-cli TTL session:<sessionId>
```

Replace `<sessionId>` with the id from the POST body. `GET` prints the user id and `createdBy`. `TTL` is a number of seconds at or under 3600.

`KEYS` lists every session when you do not have the id handy:

```powershell
docker compose -p east -f sites/docker-compose.yml exec redis redis-cli KEYS session:*
```

Sign out from the page, or with DELETE. The key is removed and the cookie is cleared. The next GET is a miss.

```powershell
curl.exe -sI -b $env:TEMP\directory-session.txt -X DELETE http://localhost:8080/api/session
curl.exe -sI -b $env:TEMP\directory-session.txt http://localhost:8080/api/session
```

The delete is `204`. The following GET is `X-Session: MISS`.

Stop the server that created the session. The key is in Redis, so the other server still answers `HIT`:

```powershell
docker compose -p east -f sites/docker-compose.yml stop web1
curl.exe -sI -b $env:TEMP\directory-session.txt http://localhost:8080/api/session
docker compose -p east -f sites/docker-compose.yml start web1
```

`X-Server-Id` is `web2` while `web1` is stopped. If `X-Session-Created-By` was `web2`, stop `web2` instead, then start it again so it rejoins.

The load balancer has no sticky cookie and no `ip_hash`. Each request goes to the next healthy server. Adding a third server is another container of the same image, with `SESSION_STORE=redis` and `SERVER_NAME=web3`, plus one line in the upstream:

```nginx
server site-web3:8080 max_fails=1 fail_timeout=5s;
```

`site-web3` is an alias on that site's network. The service name `web3` would also be visible on the backbone, where the other site can have the same name.

A session created on `web1` is a Redis key. `web3` reads it on the first request it receives. Nothing is copied onto the new process.

### In-memory sessions

A map inside one web process is the failure mode this configuration replaces. The map is still in the server, used when `SESSION_STORE=memory`. `nginx/nginx.sticky.conf` pins this machine to one web server with `ip_hash`, which is what that map needs in order to survive a second request. `sites/docker-compose.sticky.yml` selects both for one site. The running site file uses Redis and `nginx/nginx.conf`.

```powershell
$env:SITE = 'east'; $env:PEER = 'west'
docker compose -p east -f sites/docker-compose.yml -f sites/docker-compose.sticky.yml up --build -d
```

Sign in again. The previous cookie names a Redis id, and this process has an empty map. The page shows `Store: memory`. Refresh a few times. `X-Server-Id` stays on one server, and `X-Session-Created-By` matches it. Stop that server. The container name is the server id:

```powershell
docker compose -p east -f sites/docker-compose.yml stop web1
```

Reload the site, or send the cookie again. `X-Session` is `MISS`. The other server is answering, and its map never held this sign-in. The first request after the stop can take about a second while the load balancer gives up on the stopped process. Start that server when you want it back, then return to the Redis configuration:

```powershell
docker compose -p east -f sites/docker-compose.yml start web1
$env:SITE = 'east'; $env:PEER = 'west'
docker compose -p east -f sites/docker-compose.yml up --build -d
```

Sign in again. Refresh. `X-Server-Id` can change, `X-Session` stays `HIT`, and `Store` is `redis`.

## CDN

The HTML document is still the web tier, at port `8080`. That document decides where the static files come from. It asks the edge at port `8081`. If the edge does not answer, it loads the same paths from the origin at port `8082`. JS imports stay relative to whichever host served the entry script, so a fallback does not keep requesting the edge.

The origin is the stand-in for object storage. It stores the built JS and CSS under `/assets` and images under `/images`. The logo is `/images/logo.png`. Profile photos are PUT under `/images/photos/` by the API and the worker. The origin sends `Cache-Control: public, max-age=30` and `X-Origin: origin`.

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

The edge cache is the container's disk. Stopping the edge leaves those files in place, so starting it again can still answer a hit until the TTL has passed. `.\scripts\down.ps1` removes the container, and the next start is a miss.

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
docker compose -p east -f sites/docker-compose.yml exec redis redis-cli GET user:12
docker compose -p east -f sites/docker-compose.yml exec redis redis-cli TTL user:12
```

`TTL` is a number of seconds at or under 60. After it reaches 0 the key is gone, and the next profile read is a miss again.

A hit leaves the replica idle. Warm the key with the two requests above, then stop the replica and request the profile again:

```powershell
docker compose -p east -f sites/docker-compose.yml stop postgres-replica
curl.exe -sI http://localhost:8080/api/users/12
```

`X-Cache` stays `HIT`. There is no `X-Db-Fallback`, because the replica was not asked. Start it again when you want misses to use it:

```powershell
docker compose -p east -f sites/docker-compose.yml start postgres-replica
```

Redis holds at most 32mb. The policy is `allkeys-lru`: once that limit is reached, Redis removes the least recently used key to make room. Five profiles will not fill it. The setting is on the service:

```powershell
docker compose -p east -f sites/docker-compose.yml exec redis redis-cli CONFIG GET maxmemory
docker compose -p east -f sites/docker-compose.yml exec redis redis-cli CONFIG GET maxmemory-policy
```

`maxmemory` is `33554432`. `maxmemory-policy` is `allkeys-lru`.

## After an edit or a delete

Edit John Smith from http://localhost:8080/users/12. Change the first name and save. The `PUT` runs on the primary (`X-Db-Role: primary`) and deletes `user:12` from Redis. The page waits until the replica has the new row, then loads the profile through the cache. That load is a miss. The line under the name says `X-Cache: MISS`. Reload the profile and it says `X-Cache: HIT` with the new name.

The same sequence with curl, after a save from the page or with a `PUT` of your own:

```powershell
curl.exe -sI http://localhost:8080/api/users/12
curl.exe -sI http://localhost:8080/api/users/12
```

Miss, then hit. `docker compose -p east -f sites/docker-compose.yml exec redis redis-cli GET user:12` prints the new JSON. Put the name back with the same `PUT` and `"firstName":"John"`, or reset both sites' database volumes with `.\scripts\down.ps1 -Volumes` and `.\scripts\up.ps1`.

Delete is on the edit form and also deletes the Redis key, so a deleted user is not served from the cache. The key is `user:` plus the id. A miss for an unknown id is not stored: the next request for that id asks the database again.

Add a user from the list page. The new id is chosen on the primary. The profile URL misses the cache, reads the replica, and stores the new row.

## When Redis stops

The profile still loads. The cache is a copy, and the row is in PostgreSQL.

```powershell
docker compose -p east -f sites/docker-compose.yml stop redis
curl.exe -sI http://localhost:8080/api/users/12
```

`X-Cache` is `MISS` and `X-Db-Role` is `replica` (or `primary` with `X-Db-Fallback: replica` if the replica is stopped too). The site still lists and edits users. An edit while Redis is stopped still commits on the primary. There is no key to delete until Redis is back, and a stopped Redis kept nothing: the service has no snapshot and no volume.

```powershell
docker compose -p east -f sites/docker-compose.yml start redis
```

The next profile read is a miss that fills the cache. The one after that is a hit.

Sign-in does not have that fallback. `GET /api/session` and `POST /api/session` return `503` and `{ "error": "Session store is unavailable" }` while Redis is stopped. The session is the record of who is signed in, and Redis is the only copy. Starting Redis again gives an empty session store. This service has no snapshot and no volume, so the old key is gone and the next session read is `X-Session: MISS`.

Stopping `web1` still leaves the site on `web2`, including a session that was created on `web1`. Stopping `lb` takes the site down, because nothing else publishes port `8080`.

## Writes on the primary, reads on the replica

The primary accepts `POST`, `PUT`, and `DELETE`. `GET /api/users` uses the replica. `GET /api/users/:id` uses the replica only on a cache miss. Streaming replication copies the primary's write-ahead log to the replica, which applies it and serves the new row. The copy is asynchronous: a read can still show the previous row for a moment after a write. On this machine that gap is usually a fraction of a second. The profile page checks the replica before it stores the new profile in Redis, so the cached copy is the updated row.

The primary shows the replica connection:

```powershell
docker compose -p east -f sites/docker-compose.yml exec postgres-primary psql -U directory -d directory -c "SELECT application_name, state, sync_state FROM pg_stat_replication;"
```

`application_name` is `postgres-replica`, `state` is `streaming`, and `sync_state` is `async`.

There is one primary and one replica. The app does not write to both, and it does not do circular replication.

## When the replica stops

Cache misses are supposed to keep working. With Redis empty, or after a miss, stop the replica and request the user again:

```powershell
docker compose -p east -f sites/docker-compose.yml exec redis redis-cli DEL user:12
docker compose -p east -f sites/docker-compose.yml stop postgres-replica
curl.exe -sI http://localhost:8080/api/users/12
```

`X-Cache` is `MISS`, `X-Db-Role` is `primary`, and `X-Db-Fallback` is `replica`. The page says the replica is unavailable. The first read after the stop can take about a second: that is the read pool giving up on the replica before it uses the primary. That response is stored in Redis, so the next profile load is a hit. The site still lists and edits users. Those writes sit on the primary, and the replication slot holds the log until the replica is back.

```powershell
docker compose -p east -f sites/docker-compose.yml start postgres-replica
```

The replica uses the data volume it already has and streams what it missed. It does not clone again. After it is accepting connections, a profile miss has `X-Db-Role: replica` again. Don't leave the replica stopped across a long stretch of writes. The slot keeps the primary's log until the replica has applied it.

## When the primary stops

A replica can be promoted so it accepts writes. This drill does that promotion inside one site and then stops. It does not teach the web tier a new write address, and it does not connect that replica to the other site.

From the repo root, for East:

```powershell
.\scripts\promote-replica.ps1 -Site east -Yes
```

The script prints `pg_is_in_recovery()` (`t` means replica), stops `postgres-primary`, and runs `pg_promote()` on `postgres-replica`. The flag flips to `f`. That server is now a primary and will not follow the old one again.

Profile misses and the user list still use `postgres-replica`, so the site keeps loading. A cached profile is served from Redis. Writes still use `postgres-primary`, which is stopped, so an edit returns `503` and `{ "error": "Primary is unavailable" }`. Rebuild that site (this deletes its database volumes):

```powershell
$env:SITE = 'east'; $env:PEER = 'west'
docker compose -p east -f sites/docker-compose.yml down -v
docker compose -p east -f sites/docker-compose.yml up --build -d
```

## The cap on each server

Each web server still has the same ceiling:

```yaml
cpus: "0.50"
memory: 128M
```

`/health` reads those caps from the container that answered. It does not query Redis or either database. Raising `cpus` or `memory` makes one box bigger. A second server, and a second site, are the other direction.

`docker stats --no-stream` prints each web container’s memory cap in the `LIMIT` column.

## Why this stays on SQL, and why the cache is a copy

A user, one address, and zero or more phone numbers are related rows with a fixed shape. The profile response is a join. The table is small, and nothing about it is a blob, a document, or a latency-critical key lookup. A relational database is the ordinary choice here. Inside a site, the primary and the replica are that same database, split so reads can scale and a dead replica is not a dead site. The other site's copy is a later write, not a streaming replica of this primary.

Redis stores one profile response for 60 seconds, or until the key is the least recently used key in a full 32mb cache, or until an edit or delete removes it. PostgreSQL still holds the users, addresses, and phone numbers. The next miss loads the row from the database and fills the cache again. A session key in the same Redis is a different kind of record: it is the sign-in, it lasts one hour, and a stopped Redis means sign-in returns 503. Sharding comes in a later step.

## Architecture

A browser resolves `localhost` and sends the page request to the router on port `8080`. The router picks East or West from `X-Region` or the `region` cookie, and if that site's load balancer does not accept the connection it tries the other site. The site load balancer forwards to `web1` or `web2`, with no sticky session. That process serves the HTML and the JSON API. The HTML then asks the edge for JS, CSS, and images. The edge serves a stored copy or fetches the file from the origin and stores it for 30 seconds. If the edge does not answer, the browser asks the origin for the same path. A profile read checks that site's Redis. A hit returns the stored JSON. A miss uses that site's `postgres-replica`, unless that connection fails, in which case the same query runs on the primary, and the result is stored for 60 seconds. A write uses that site's `postgres-primary`, appends an outbox row, and an update or delete removes the profile key. `sync` copies the outbox to the other site after two seconds. Sign-in writes a `session:` key in this site's Redis and sets the `sid-east` or `sid-west` cookie. The next request to this site reads that key on whichever of its web servers receives it. The primary streams its write-ahead log to its replica. The user list always uses the replica path and is not stored in Redis.

```mermaid
flowchart LR
  browser[Browser]
  router["router :8080"]
  edge["edge :8081"]
  origin["origin :8082"]
  east["East: lb, web, Redis, primary, replica"]
  west["West: lb, web, Redis, primary, replica"]

  browser --> router
  browser -->|JS, CSS, images| edge
  browser -->|edge down| origin
  edge --> origin
  router --> east
  router --> west
  east -->|outbox, after 2s| west
  west -->|outbox, after 2s| east
```

`router/nginx.conf` is the public entry. It does not pin a client to a site except by the region header or cookie. `nginx/nginx.conf` is one site's load balancer. It does not pin a client to a web server. `nginx/nginx.sticky.conf` is the `ip_hash` drill, mounted only through `sites/docker-compose.sticky.yml`. `edge/nginx.conf` is the CDN cache. `origin/nginx.conf` is the file server. `server/src/index.js` handles a request that reaches a web server in this order:

1. Set `X-Request-Id`, `X-Server-Id` to this container’s `SERVER_NAME`, and `X-Site` to `east` or `west`. When the response finishes, a JSON line records the request id, server id, status, and latency. `/health` and `/metrics` skip that line and the request counters.
2. `GET /health` returns that name, the site, the process RSS, and the container CPU and memory limits.
3. `GET /metrics` returns this process's Prometheus registry.
4. `GET /api/session` reads the `sid-east` or `sid-west` cookie and loads that session from this site's Redis, or from this process when `SESSION_STORE=memory`. `X-Session` is `HIT` or `MISS`. A hit also sets `X-Session-Created-By`.
5. `POST /api/session` checks the user on the replica, stores a new session, and sets the cookie. `DELETE /api/session` removes the session and clears the cookie.
6. `GET /api/users` reads the replica and returns JSON. `X-Db-Role` is `replica`, or `primary` with `X-Db-Fallback: replica` when the replica did not answer.
7. `GET /api/users/:id` checks Redis. A hit returns the stored profile with `X-Cache: HIT` and counts a cache hit. A miss reads the replica, or the primary when the replica did not answer, stores the user for 60 seconds, returns it with `X-Cache: MISS`, and counts a cache miss.
8. `POST /api/users`, `PUT /api/users/:id`, and `DELETE /api/users/:id` write the primary and an outbox row. `X-Db-Role` is `primary`. The update and the delete also remove that user's profile key. They leave session keys in place until the hour is up.
9. `POST /internal/replicate` applies a copy from the other site. The router answers `404` for that path. A web server accepts it with the replicate token.
10. A file that is still on this server (`index.html`, the favicon) is returned as that file.
11. `/assets` and `/images` answer `404`. Those files are on the origin.
12. Any other non-API path gets `index.html`. The React router then renders the list or a profile. A direct visit to `/users/12` works because of this.

The image build compiles the React app once. The tag is `directory-web:step11`. The web image keeps `index.html` and the favicon and runs the API. The same image runs `sync` with `node src/sync.js` and the worker with `node src/worker.js`. The origin image keeps the JS, CSS, and images, and a writable `images/photos` directory. Both sites run that web tag. Each web server opens a pool to `DATABASE_WRITE_URL`, a pool to `DATABASE_READ_URL`, and a client to `REDIS_URL`. It connects to RabbitMQ when a photo is uploaded. Schema and seed belong to each primary, in `db/schema.sql` and `db/seed.sql`, which Postgres runs only when that primary volume is empty. `db/primary-init.sh` creates the `replicator` role on that same first start. `db/replica-entrypoint.sh` clones the primary into the replica volume if that volume is empty, then starts Postgres as a hot standby. A primary created before this step gains `photo_status` and `photo_ext` when its web server starts.

## API

Every response includes `X-Site: east` or `X-Site: west`, and `X-Server-Id: web1` or `X-Server-Id: web2`. The router adds `X-Region-Requested`. API responses that used a database include `X-Db-Role`. Profile reads include `X-Cache`. Session responses include `X-Session-Store` and `X-Session`.

| Method and path | Where it reads or writes | Result |
| --- | --- | --- |
| `GET /health` | neither | The answering server’s name, site, process RSS, and CPU and memory limits |
| `GET /api/session` | Redis, or this process in the sticky drill | The current sign-in, or `{ "signedIn": false }` with `X-Session: MISS` |
| `POST /api/session` | replica, then Redis | `201` and the new session. The `sid-east` or `sid-west` cookie is set. Unknown user is `404` |
| `DELETE /api/session` | Redis | `204`. The session key is removed and the cookie is cleared |
| `GET /api/users` | replica | Every user, ordered by last name, then first name |
| `GET /api/users/12` | Redis, then the replica on a miss | One user. `X-Cache` is `HIT` or `MISS` |
| `GET /api/users/999` | Redis, then the replica on a miss | `404` and `{ "error": "User not found" }`. A missing user is not stored |
| `GET /api/users/abc` | neither | `400` and `{ "error": "User id must be a number" }` |
| `POST /api/users` | primary | `201` and the created user. The id is assigned on the primary |
| `PUT /api/users/12` | primary, then Redis `DEL` | The updated user. The cached profile is removed. A photo already on the row stays |
| `POST /api/users/12/photo` | origin, primary, RabbitMQ | `202` and the user with `photo.status` `processing`. The body is the file |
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

User 12 is the object shape used in the chapter, plus `originSite`, `updatedAt`, and `photo`. A seed row has `"originSite": "seed"` and `"photo": null`. A row written on a site keeps that site's name after it is copied. The profile page prints this payload under **API response**.

## Data

Each site has its own `directory` database. The replica catches up from that site's primary. The tables:

| Table | Holds |
| --- | --- |
| `users` | `id`, first name, last name, `origin_site`, `updated_at`, `photo_status`, `photo_ext` |
| `addresses` | One address per user: street, city, state, postal code |
| `phone_numbers` | Zero or more numbers per user |
| `outbox` | Writes waiting to be copied, then `sent_at` once they have been |
| `user_deletes` | A deleted id and the time of the delete, so an older copy cannot recreate it |

Seeded users:

| Id | Name | City |
| --- | --- | --- |
| 7 | Mina Cho | Seattle |
| 3 | Ada Okonkwo | Chicago |
| 18 | Luis Ortega | Austin |
| 24 | Priya Raman | San Jose |
| 12 | John Smith | New York |

The application role is `directory` with password `directory`. The replica connects as `replicator` with password `replicator`. The replicate token is `directory-replicate`. The origin PUT token is `directory-origin`. RabbitMQ uses the same `directory` / `directory` login as Postgres, and its management UI is on the host. Redis has no password. All of these are only for this local Compose network. Redis and both Postgres services on a site are unreachable from the host. The other site reaches a primary only through `/internal/replicate` on that site's load balancer. The worker reaches it through `/internal/photos/:id/ready`.

## Layout

| Path | Role |
| --- | --- |
| `client/` | React + Vite source. The image build emits the HTML for the web tier and the JS, CSS, and images for the origin |
| `client/public/images/logo.png` | The logo the edge caches. The version query is added in the page |
| `client/src/SessionBar.jsx` | The signed-in line, and sign-out |
| `server/src/index.js` | The HTTP server, `X-Server-Id`, `X-Site`, `X-Request-Id`, `X-Db-Role`, `X-Cache`, `X-Session`, `/metrics`, and the user, session, photo, and replicate routes |
| `server/src/log.js` | One JSON object per line on stdout |
| `server/src/metrics.js` | Request, cache, and session metrics for Prometheus |
| `server/src/worker.js` | Consumes `photo-jobs`, resizes the original, and marks the photo ready |
| `server/src/queue.js` | Publishes a durable photo job and waits for the broker to confirm it |
| `server/src/origin.js` | PUT and GET against the origin, with the origin token on PUT |
| `server/src/photos.js` | Queue name, content types, and the origin paths for a photo |
| `server/src/sync.js` | Reads this site's outbox and copies it to the other site after the delay |
| `server/src/sessions.js` | Session id, per-site cookie, Redis key, and the in-memory map used by the sticky drill |
| `server/src/cache.js` | Read-through Redis cache, 60 second TTL, and invalidation |
| `server/src/db.js` | Reads, writes, the outbox, and replica fallback |
| `server/src/userInput.js` | Checks a create or update body |
| `router/nginx.conf` | The geo router. Port 8080 on the host. `X-Region` or the `region` cookie, then the other site if the first does not answer |
| `nginx/nginx.conf` | One site's load balancer. No host port, web servers on that site's network, no sticky session |
| `nginx/nginx.sticky.conf` | The same balancer with `ip_hash`, for the in-memory drill |
| `edge/nginx.conf` | The CDN edge. `proxy_cache`, 30 second TTL from the origin, `X-Cache-Status` |
| `origin/nginx.conf` | The origin file server. `Cache-Control`, `X-Origin`, and PUT for `/images/photos/` |
| `db/schema.sql` | Tables, applied when a primary volume is first created |
| `db/seed.sql` | The five users, applied with the schema on each site |
| `db/primary-init.sh` | Replication role and `pg_hba.conf` line, applied with the schema |
| `db/replica-entrypoint.sh` | Clone the primary, then run as a hot standby |
| `observability/` | Prometheus scrape config, Loki, Promtail, and the Grafana dashboard |
| `rabbitmq/enabled_plugins` | Management UI and the Prometheus plugin |
| `ci/docker-compose.yml` | Postgres, Redis, and one web server for the smoke test |
| `.github/workflows/smoke.yml` | Builds `directory-web:step11` and requests `GET /api/users/12` |
| `scripts/up.ps1` | Create the shared network, start east, start west on the same image tag, start the public tier |
| `scripts/down.ps1` | Stop all three projects. `-Volumes` drops the database volumes |
| `scripts/promote-replica.ps1` | Stop one site's primary and promote that site's replica |
| `Dockerfile` | Multi-stage image. `web` is tagged `directory-web:step11` and serves HTML and the API. The worker runs that same image. `origin` serves the built assets and images |
| `docker-compose.yml` | The router on `8080`, the edge on `8081`, the origin on `8082`, RabbitMQ on `15672`, the worker, Loki, Prometheus on `9090`, and Grafana on `3000` |
| `sites/docker-compose.yml` | One site: load balancer, `web1`, `web2`, `sync`, Redis, primary, replica, and the nginx, Redis, and Postgres exporters. Run it twice, as projects `east` and `west` |
| `sites/docker-compose.sticky.yml` | Override for one site: `SESSION_STORE=memory` and the sticky nginx config |
| `DESIGN.md` | Later steps in the chapter |
