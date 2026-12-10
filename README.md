# Directory

A user directory with the web tier and the database on separate servers: a React site and a JSON API in one container, PostgreSQL in another.

This is step 2 of a local walkthrough of Chapter 1 in *System Design Interview* by Alex Xu (ByteByteGo). The full sequence, from a single server through a load balancer, replication, cache, and sharding, is in [DESIGN.md](DESIGN.md).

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

`docker compose ps` shows two services. `web` publishes port `8080`. `postgres` publishes nothing: only containers on the Compose network can reach it, at `postgres:5432`. The web log says it connected to PostgreSQL and is listening. The postgres log shows the schema and seed scripts on a fresh data volume.

Stop the foreground process with Ctrl+C. `docker compose down` removes both containers and leaves the named volume `postgres_data`, so the next start serves the same rows and does not run the seed again. `docker compose down -v` deletes that volume. The next start creates an empty database and runs `db/schema.sql` and `db/seed.sql`.

After a code change, run `docker compose up --build` so the web image is rebuilt. Logs are `docker compose logs`.

## Why this stays on SQL

A user, one address, and zero or more phone numbers are related rows with a fixed shape. The profile response is a join. The table is small, and nothing about it is a blob, a document, or a latency-critical key lookup. A relational database is the ordinary choice here. Cache, sessions, and sharding come in later steps, when the chapter introduces them.

## Architecture

A browser resolves `localhost` and sends HTTP to the web container. That process serves the React app and the JSON API. User rows live on a second container. The two can be stopped, started, and scaled separately. There is still no load balancer or cache.

```mermaid
flowchart LR
  browser[Browser]
  web["web container :8080"]
  ui[React files]
  api[JSON API]
  db[("postgres, private network")]

  browser --> web
  web --> ui
  web --> api
  api --> db
```

`server/src/index.js` handles every request in this order:

1. `GET /api/users` and `GET /api/users/:id` read PostgreSQL and return JSON. This is the mobile-client path from the chapter. It is mounted at `/api` so the site can use `/users/:id` as a page.
2. Any other path that matches a built file (the React app, CSS, JS) is returned as that file.
3. Any other non-API path gets `index.html`. The React router then renders the list or a profile. A direct visit to `/users/12` works because of this.

The image build does the split once: the Dockerfile compiles the React app, then the runtime image runs Node with those static files and the API. At request time there is still one web process. It opens a connection pool to `DATABASE_URL` and does not create tables. Schema and seed belong to the database server, in `db/schema.sql` and `db/seed.sql`, which Postgres runs only when the data volume is empty.

## The data survives a new web container

Stopping `web` does not touch Postgres. Recreating `web` connects to the same volume and serves the same users.

```powershell
docker compose exec postgres psql -U directory -d directory -c "UPDATE users SET first_name = 'Jonathan' WHERE id = 12;"
docker compose up -d --force-recreate --no-deps web
```

http://localhost:8080/api/users/12 then returns `"firstName": "Jonathan"`. The new container did not reseed. Put the name back with the same command and `'John'`, or reset the whole database with `docker compose down -v` and `docker compose up --build`.

## API

| Method and path | Result |
| --- | --- |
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
| `server/src/index.js` | The HTTP server |
| `server/src/db.js` | Queries against PostgreSQL |
| `db/schema.sql` | Tables, applied when the Postgres volume is first created |
| `db/seed.sql` | The five users, applied with the schema |
| `Dockerfile` | Multi-stage image: build the client, then run the server |
| `docker-compose.yml` | `web` on port `8080`, and `postgres` with no published port |
| `DESIGN.md` | Later steps in the chapter |
