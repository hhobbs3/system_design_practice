# System Design Practice

A local, hands-on walkthrough of Chapter 1 of *System Design Interview* by Alex Xu (ByteByteGo): **Scale From Zero to Millions of Users**.

The chapter starts with one server and adds a component at a time until the system can serve a large user base. This repo follows that same order. Each step is one reviewable change, meant to be one commit, so the git history is the record of how the design grew.

Everything runs on your machine with [Docker Desktop](https://www.docker.com/products/docker-desktop/) and Docker Compose. There is no paid hosting. DNS, a load balancer, a database, a cache, a CDN, a queue, and metrics all have a local stand-in that behaves like the component in the book.

Current step: **8 — Stateless web**. Steps 9–12 are still plans.

## How we will work

1. This document lists every step. The next one is built when you ask for it. Run instructions for the current step live in `README.md`.
2. We implement one step at a time. The working tree always matches the latest completed step.
3. You commit each step yourself, with the suggested message (or your own).
4. Earlier designs stay available by checking out that commit.
5. `docker compose up --build` is the way to run the system at every step.

## Run

Current step: **8 — Stateless web**. Docker Desktop has to be running. Instructions for this step are in [README.md](README.md).

```powershell
docker compose up --build
```

- Site: http://localhost:8080
- Profile for user 12: http://localhost:8080/users/12
- API: http://localhost:8080/api/users/12
- Health: http://localhost:8080/health
- Edge: http://localhost:8081
- Origin: http://localhost:8082
- Logo: http://localhost:8081/images/logo.png?v=1

`docker compose ps` shows `lb`, `edge`, `origin`, `web1`, `web2`, `redis`, `postgres-primary`, and `postgres-replica`. `lb` publishes `8080` and does not pin a browser to one web server. Sign-in sets a `sid` cookie and stores the session in Redis for one hour (`X-Session: HIT` or `MISS`, `X-Session-Created-By` for the server that handled sign-in). `X-Server-Id` can change while that session stays. `docker-compose.sticky.yml` is the in-memory drill: `ip_hash` plus `SESSION_STORE=memory`. Stop the server named by `X-Server-Id` and that sign-in is gone. Adding another web server needs no session copy, because the key is already in Redis. `edge` publishes `8081` and caches origin files for 30 seconds (`X-Cache-Status: HIT` or `MISS`). `origin` publishes `8082`. `logo.png?v=2` is a different object from `v=1`. Stopping `edge` leaves the page loading JS, CSS, and images from `origin`. The HTML stays on the web tier. `GET /api/users/:id` checks Redis first (`X-Cache: HIT` or `MISS`, 60 second TTL). A miss reads the replica and stores the row. A hit does not query a database. Update and delete remove that key. If Redis is stopped, the profile still comes from the database, and sign-in returns 503 because the session has no other copy. Writes go to the primary. The user list, and a profile miss, use the replica (`X-Db-Role: replica`) and fall back to the primary if the replica is stopped (`X-Db-Fallback: replica`). `scripts/promote-replica.ps1` stops the primary and promotes the replica. `web1` and `web2` share one image and publish no host port. Every response includes `X-Server-Id`. Each web container is still limited to `0.50` CPU and `128M`. Redis and both Postgres services publish no host port. Redis keeps at most 32mb and evicts with `allkeys-lru`. `docker compose down` leaves both database volumes and drops the Redis cache, the sessions, and the edge cache with those containers. The origin files stay in the origin image. `docker compose down -v` drops the database volumes too, and the next start runs the schema and seed again, including user 12 (John Smith).

Stop with Ctrl+C.

The API is mounted at `/api` so the React profile page can use `/users/:id`.

## The application

One small product runs through every step, so each new component has a real job.

**User directory**

- A React web UI to list users, open a profile, edit it, sign in, and (later) upload a profile photo.
- A JSON API for the same data. The book’s mobile-client path is `GET /users/12`, which returns a user object. We keep that route for the whole chapter.

Reads, writes, login sessions, static images, and a slow photo job are enough to exercise every tier in the chapter. We will not bolt on a new demo app per step.

## Stack

| Piece | Choice | Why |
| --- | --- | --- |
| Web UI | React + Vite | Familiar UI framework. The production build is static files the server (and later the CDN) can host. |
| API | Node.js | Same language as the UI. One process can serve the built React app and the JSON API, which matches the book’s single server. |
| Packaging | Docker Compose | Each component is a container. Private traffic stays on a Compose network. Only the public entrypoint publishes a port. |
| Database, step 1 | SQLite, file inside the web container | A real database that lives on the same server. |
| Database, step 2 onward | PostgreSQL | The book’s default for most applications. Replication and multiple servers are straightforward in Docker. |
| Load balancer and CDN edge | nginx | One image can balance HTTP and, later, cache static files with a TTL. |
| Cache and sessions | Redis | The shared, in-memory store the chapter uses for cache and for stateless session data. |
| Queue | RabbitMQ | A visible producer/consumer queue with a management UI. |
| Metrics | Prometheus + Grafana | Host, tier, and business metrics on your machine. |
| Logs | JSON logs on stdout, plus Loki | Per-container logs via Docker, and one place to search them. |

## What each book piece becomes

| Book component | Local stand-in |
| --- | --- |
| DNS | `localhost` until the data-center step, then a small router that picks a site from a region hint |
| Single server | One container: React build + API + SQLite file |
| Separate database server | A PostgreSQL container on the Compose network |
| Vertical scaling | CPU and memory limits on that container |
| Load balancer | nginx in front of two or more web containers |
| Private IPs | Compose network. Web containers publish no host port |
| Primary/replica databases | PostgreSQL streaming replication. Writes go to the primary, reads to the replica |
| Cache tier | Redis, read-through from the API |
| CDN | nginx cache in front of an origin that stores images and other static files. TTL via `Cache-Control`. If the edge is stopped, the UI requests the origin directly |
| Stateless web tier | Sign-in session stored in Redis, readable by every web container |
| Multiple data centers | Two Compose stacks (`east` and `west`) and a router that sends traffic to one of them |
| Message queue | RabbitMQ. The API publishes a photo job; a worker resizes the image |
| Logging, metrics, automation | JSON logs, Loki, Prometheus, Grafana, and a GitHub Action that builds the image and runs a smoke test |
| Sharding | Four PostgreSQL shards. The API routes with `user_id % 4` |

## Steps

The order matches the chapter. Cache, the CDN, the queue, and the rest appear when the chapter introduces them, so step 1 stays a single server.

```mermaid
flowchart LR
  s1[1 Single server] --> s2[2 Database]
  s2 --> s3[3 Scale up vs out]
  s3 --> s4[4 Load balancer]
  s4 --> s5[5 Replication]
  s5 --> s6[6 Cache]
  s6 --> s7[7 CDN]
  s7 --> s8[8 Stateless web]
  s8 --> s9[9 Data centers]
  s9 --> s10[10 Message queue]
  s10 --> s11[11 Logs and metrics]
  s11 --> s12[12 Sharding]
```

### Step 1 — Single server

**Book:** Users resolve a domain, then send HTTP to one server. That server returns HTML for the website and JSON for API clients. The web app and the database share the machine.

**What we add**

- `client/`: React + Vite. Pages for the user list and a user profile.
- `server/`: Node API. `GET /api/users` and `GET /api/users/:id`. Seed data includes a user `12` whose JSON shape matches the chapter’s example (id, name, address, phone numbers).
- SQLite stored inside the container, so the database is on the same server.
- One multi-stage `Dockerfile`: build the React app, then run Node. Node serves the built UI and `/api`.
- `docker-compose.yml` with a single service, `web`, publishing port `8080`.

**What you can observe**

- `http://localhost:8080` shows the React app.
- `http://localhost:8080/api/users/12` returns JSON.
- `docker compose ps` shows one container.

**Suggested commit:** `Add single server with React UI, JSON API, and SQLite`

### Step 2 — Database on its own server

**Book:** Split the web tier and the data tier so each can scale on its own. Use a relational database unless the data is unstructured, needs extreme latency, or is only serialized documents.

**What we add**

- A `postgres` service on the Compose network, with no published port.
- The API talks to PostgreSQL instead of the SQLite file.
- Schema and seed SQL checked into the repo.
- A short note in this README on why this app stays on SQL: users, addresses, and phone numbers are relational and the volume is ordinary.

**What you can observe**

- Stopping `web` leaves the data in `postgres`. Starting a new `web` container still serves the same users.
- The web container and the database container are separate in `docker compose ps`.

**Suggested commit:** `Move the database to its own PostgreSQL server`

### Step 3 — Vertical scaling vs horizontal scaling

**Book:** Scaling up adds CPU and memory to one machine and has a hard ceiling and no failover. Scaling out adds machines. The next section uses a load balancer to do that.

**What we add**

- CPU and memory limits on `web` in Compose, as the concrete meaning of “scale up.”
- A small `/health` response that includes the server name and process memory, so the limit is visible.
- No second web server yet. That is step 4.

**What you can observe**

- The running container is capped, and raising the limit is a one-line Compose change on the same container.
- A written limit in the README: a bigger box still dies when that box dies.

**Suggested commit:** `Show vertical scaling limits on the single web server`

### Step 4 — Load balancer

**Book:** Clients use the load balancer’s address. The balancer spreads requests across web servers on private addresses. If one web server dies, the other keeps serving. Adding a server adds capacity.

**What we add**

- An `nginx` service as the only published port (`8080`).
- Two web services, `web1` and `web2`, with no host ports. They share the same image and the same database.
- Each response includes `X-Server-Id: web1` or `web2`.
- nginx health checks. A stopped web container drops out of rotation.

**What you can observe**

- Refresh the profile page or curl the API and see the server id alternate.
- `docker compose stop web1` and keep using the site through `web2`.
- Start `web1` again and see it rejoin.

**Suggested commit:** `Add an nginx load balancer and a second web server`

### Step 5 — Database replication

**Book:** The primary accepts writes. Replicas accept reads. Most apps read more than they write, so replicas are how the data tier scales. If a replica dies, reads use another replica or the primary. If the primary dies, a replica can be promoted.

**What we add**

- PostgreSQL streaming replication: `postgres-primary` and `postgres-replica`.
- API write paths (`POST`, `PUT`, `DELETE` for a user) use the primary.
- API read paths use the replica.
- A profile edit form in the React app so a write is easy to trigger.
- A documented failover drill: stop the replica and confirm reads fall back to the primary.

Promoting a replica to primary is included as a scripted drill. Multi-primary and circular replication stay out, matching the chapter.

**What you can observe**

- Create or edit a user, then read them back.
- Stop the replica and see reads continue.
- Inspect the replica and see the new row after it catches up.

**Suggested commit:** `Replicate PostgreSQL and split reads from writes`

### Step 6 — Cache

**Book:** A cache tier holds expensive or frequently read data in memory. The read-through path is: check the cache, and on a miss query the database, store the result, and return it. Set a TTL. Evict when full. Do not treat the cache as the system of record.

**What we add**

- A Redis service.
- Read-through caching for `GET /users/:id`, with a TTL of 60 seconds.
- Cache invalidation on user update and delete.
- Response header `X-Cache: HIT` or `MISS`.
- A short comment in the cache module on LRU (Redis’s default max-memory policy when we set a max memory) and on why a user row still lives in PostgreSQL.

**What you can observe**

- The first profile load is a miss. The next load is a hit and does not need the replica.
- Edit the user and the next read is a miss, then a hit with the new data.
- Stop Redis and the API still serves from the database.

**Suggested commit:** `Add a Redis read-through cache for user profiles`

### Step 7 — CDN

**Book:** A CDN caches static files (JS, CSS, images) near the user. The edge fetches from the origin on a miss, honors a TTL, and serves later requests from cache. Clients need a fallback if the CDN is down. Version the URL to invalidate an object.

**What we add**

- An `origin` container that stores static assets and profile images (a small local stand-in for object storage).
- An `edge` nginx container with `proxy_cache` and a short TTL.
- The React app loads JS, CSS, and images from the edge URL.
- A version query (`logo.png?v=1`) for invalidation.
- If the edge container is stopped, the UI loads the same files from the origin URL.

**What you can observe**

- The first image request is a miss at the edge. The next is a hit (`X-Cache-Status`).
- Change the version query and see a fresh fetch.
- Stop `edge` and reload. The page still gets its files from `origin`.

**Suggested commit:** `Serve static assets from a local CDN edge with origin fallback`

### Step 8 — Stateless web tier

**Book:** A stateful server remembers the client, so the load balancer must keep sending that client to the same machine (sticky sessions). That makes failure and scaling harder. A stateless server keeps session data in a shared store, so any web server can handle the next request.

**What we add**

- “Sign in” on a user profile. The session is a random id.
- First, an in-memory session on each web server, with nginx sticky sessions, so the failure mode is visible: sign in on `web1`, stop `web1`, and the session is gone.
- Then move the session to Redis and turn sticky sessions off. Any server can read it.
- Compose scale notes: adding `web3` requires no session migration.

**What you can observe**

- With in-memory sessions, killing the server that handled login logs you out.
- With Redis sessions, `X-Server-Id` can change on every request and you stay signed in.

Both behaviors land in this step so the commit shows the problem and the fix. The sticky configuration is removed in the same change once the shared store works.

**Suggested commit:** `Move sessions to Redis so any web server can handle a user`

### Step 9 — Data centers

**Book:** GeoDNS sends users to a nearby site. If a site fails, all traffic goes to a healthy site. The hard parts are traffic redirection, data synchronization, and keeping deploys consistent.

**What we add**

- Two Compose projects, `east` and `west`. Each has its own load balancer, web servers, Redis, and PostgreSQL primary.
- A `router` container in front of both. A `X-Region: east|west` header (and a region control in the UI) stands in for geoDNS.
- Asynchronous copy of user writes from each site’s primary to the other site, so a failover still has the rows.
- The same image tag deployed to both sites.

This is a local simulation of two sites and a traffic director. It is not real anycast or a managed DNS network.

**What you can observe**

- Choose East or West in the UI and see the site id change.
- Stop the West stack and see the router send everyone East.
- Write a user in East and, after a short delay, read them from West.

**Suggested commit:** `Add east and west sites with a geo router and async data sync`

### Step 10 — Message queue

**Book:** Producers publish messages; consumers process them later. The queue lets the two sides scale separately and keeps work buffered if a consumer is down. The chapter’s example is photo customization (crop, sharpen, blur).

**What we add**

- RabbitMQ, plus its management UI on a local port.
- Profile photo upload on the web server. The API stores the original on the origin and publishes a job.
- A `worker` container that consumes jobs and writes a resized image back to the origin.
- The profile page shows “processing” until the resized image exists.

**What you can observe**

- Upload a photo, see the job in the RabbitMQ UI, then see the resized image.
- Stop the worker, upload again, start the worker, and see the queued job finish.
- Scale `worker` to two containers and watch jobs split between them.

**Suggested commit:** `Process profile photos asynchronously with RabbitMQ`

### Step 11 — Logging, metrics, and automation

**Book:** At a larger size you need error logs in one place, host metrics (CPU, memory, disk), tier metrics (database, cache), and business metrics (daily active users). Automation covers build, test, and deploy so every site stays consistent.

**What we add**

- JSON logs from the API and the worker (request id, server id, status, latency).
- Loki for search across containers.
- Prometheus scraping the API, nginx, Postgres, and Redis. Grafana dashboards for request rate, cache hit ratio, queue depth, and a count of signed-in users.
- A GitHub Action that builds the web image and runs an API smoke test (`GET /api/users/12`) on every push. Deploy stays local: the same image tag is what both sites run.

**What you can observe**

- A failed request in Grafana/Loki with the server id attached.
- Cache hit ratio moving as you reload a profile.
- The Action result on a push.

**Suggested commit:** `Add centralized logs, metrics dashboards, and a CI smoke test`

### Step 12 — Database sharding

**Book:** When one primary cannot hold the data or the write rate, split the data into shards that share a schema. A sharding key (here `user_id`) picks the shard, for example `user_id % 4`. Watch for resharding, hot shards, and joins that used to be one SQL statement.

**What we add**

- Four PostgreSQL primaries, `shard0` through `shard3`.
- A router in the API: `user_id % 4`. Reads and writes for that user go to one shard.
- The user list fans out to all four shards and merges in the API, which makes the cross-shard query visible in code.
- A short reshard note and a script that prints where each user lives. Moving users between shards when the modulus changes is documented as a manual data move, which is the pain the chapter describes.
- Redis continues to hold sessions, which is the chapter’s move of non-relational data into a store that is easy to scale.

**What you can observe**

- Create users and see them land on different shards (`X-Shard`).
- The profile page still loads with one shard query.
- The list page hits every shard.

**Suggested commit:** `Shard users across four PostgreSQL servers by user id`

## Where the chapter ends

The chapter’s closing checklist, and where it lives in this repo:

| Chapter guidance | Step |
| --- | --- |
| Keep the web tier stateless | 8 |
| Redundancy at every tier | 4, 5, 9 |
| Cache data | 6 |
| Multiple data centers | 9 |
| Static assets on a CDN | 7 |
| Shard the data tier | 12 |
| Split tiers into their own services | 2, 6, 7, 10 |
| Monitor the system and automate | 11 |

Later chapters (rate limiting, consistent hashing, a key-value store, a unique-id generator, and the system-design problems) are out of scope until this chapter is finished. They can build on the same Compose setup.

## Decisions

Confirmed for this chapter:

1. **Node.js for the API**, in the same repo as the React app, so one container can serve both in step 1.
2. **PostgreSQL** once the database leaves the web server. SQLite only for the single-server step.
3. **RabbitMQ** for the queue, so the queue is its own component with a management UI.
4. **Prometheus, Grafana, and Loki** in step 11.
5. **Git history is how you revisit an earlier step.** The branch tip is always the latest design.

## Next action

Step 8 is the system you can run. Step 9 (data centers) waits until you ask for it.

Suggested commit for this step: `Move sessions to Redis so any web server can handle a user`
