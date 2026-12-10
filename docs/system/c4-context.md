# System Architecture

## Level 1: Business Context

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

## Level 2: Container Architecture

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
