# Monitor Server

Backend of the Access Monitor Suite, version 2. It manages the websites and pages of public entities, crawls them, evaluates their web accessibility and serves the results, reports, stamps and statements to its users and to the public Observatory.

## Architecture

### Business context

```mermaid
graph LR
    Admin((Administrator AMS))
    Monitor((MyMonitor User))
    Observatory((Observatory Dashboard))
    Extension[AccessMonitor Extension]
    TargetWeb[Websites]
    System[("Monitor Server System")]

    Admin -->|Manage users and websites| System
    Admin -->|Evaluate websites and pages| System
    Admin -->|Analytics, reports, stamps and declarations| System
    Monitor -->|Manage and evaluate their websites| System
    Observatory -->|Query aggregated data| System
    Extension -->|Export report file| Admin
    Admin -->|Optionally upload an exported report| System
    System -->|Crawl and evaluate, on request or quarterly| TargetWeb
```

### Containers

```mermaid
graph TD
    Users((AMS and MyMonitor users))
    Extension[AccessMonitor Extension]
    Web[Target Websites]
    Observatory((Observatory Dashboard))

    subgraph System [Monitor Server System]
        API["monitor-server (NestJS): API, SSE, crons, crawlers, page extractors, ClickHouse consumer"]
        Worker["monitor-evaluations: evaluation and upload workers"]
        FGA[OpenFGA]
        Jobs[(Redis: BullMQ)]
        Stream[(Redis Stream)]
        PG[(PostgreSQL)]
        CH[(ClickHouse)]
        S3[(S3)]
        Cache[(Redis Cache)]
    end

    Users -->|HTTPS/REST and SSE| API
    Observatory -->|Public aggregated statistics| API
    Extension -->|Export report file| Users
    Users -->|AMS: start and finish an upload| API
    Users -->|AMS: report file, presigned URL| S3
    API -->|Check permissions| FGA
    API -->|Read, write and invalidate cache| Cache
    API -->|CRUD and outbox| PG
    API -->|Enqueue jobs| Jobs
    Jobs --> Worker
    API -->|Crawl| Web
    Worker -->|Evaluate| Web
    Worker -->|Evaluations and page status| PG
    Worker -->|Reports| S3
    Worker -->|AMS metrics| Stream
    Stream --> API
    API -->|Batch insert and OLAP queries| CH
    API -->|Read and delete reports| S3
```

The evaluation and ingestion flows are described in [Data Pipelines](docs/system/data-pipelines.md).

## Requirements

- Node.js 22
- PostgreSQL, Redis, ClickHouse and [OpenFGA](https://openfga.dev)
- An S3 bucket (see `template.yaml`)
- The [monitor-evaluations](https://github.com/amagovpt/monitor-evaluations) service, required to run evaluations and report uploads

Ensure PostgreSQL, Redis, ClickHouse, OpenFGA, S3, and `monitor-evaluations` are running before starting the server (the API can boot for basic routes/Swagger, but evaluation and ingestion flows depend on the worker service).

## Getting started

```bash
npm ci
cp .env.example .env.dev   # fill in the values
fga store create --model openfga/model.fga   # gives FGA_STORE_ID and FGA_MODEL_ID
npm run start:dev
```

Database schemas and initial seed data are not versioned in this repository, request the baseline SQL dump/scripts from the team and apply them before starting the server.

The API listens on `http://localhost:3000` and the Swagger documentation is at `/api`.

## Tests and checks

| Command                    | What it does                                    |
| -------------------------- | ----------------------------------------------- |
| `npm run test:unit`        | Unit tests                                      |
| `npm run test:integration` | Integration tests, with Testcontainers          |
| `npm run openfga:test`     | Authorization model tests (needs the `fga` CLI) |
| `npm run semgrep:test`     | Tests of the custom security rules              |
| `npm run lint`             | ESLint, fixing what it can                      |
| `npm run build`            | Production build                                |

## Project structure

| Path                                | Content                                                                               |
| ----------------------------------- | ------------------------------------------------------------------------------------- |
| `src/core`                          | Infrastructure: authentication, authorization, queues, cache, ClickHouse, telemetry   |
| `src/domains`                       | Business areas: identity, inventory, allocations, audit engine, compliance, analytics |
| `src/integrations`                  | Interfaces for external systems: Observatory and seal API                             |
| `src/common`                        | Shared repositories, decorators, DTOs and utilities                                   |
| `openfga`, `clickhouse`, `postgres` | Authorization model and database scripts                                              |

## Documentation

- [System context](docs/system/c4-context.md)
- [Data pipelines](docs/system/data-pipelines.md)
- [Quarterly cycle](docs/core-domain/quarterly-cycle.md)
- [Permissions matrix](docs/security/permissions-matrix.md)
- [Autenticação.Gov integration](docs/security/authn-gov-integration.md)

## License

[MIT](LICENSE) © ARTE | Agência para a Reforma Tecnológica do Estado, I.P.
