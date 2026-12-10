# Monitor Server System

Bem-vindo ao repositório do Monitor Server System.

## Arquitetura

Para uma visão detalhada sobre o desenho do sistema, incluindo os contextos de negócio e a estrutura técnica de contêineres, consulta a nossa documentação oficial:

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

## Evaluation Processing

```mermaid
graph TD
    Request([API request or quarterly cron]) -->|website jobs| Dispatch[(Page dispatch queues)]
    Request -->|page jobs| Eval[(Evaluation queues: public, private, quarterly)]
    Dispatch -->|Page extractors| Eval
    Upload([AMS user uploads an exported report]) --> Outbox[(Outbox in PostgreSQL)]
    Outbox -->|Relayer, every 5s| UploadQ[(Upload queue)]

    Eval --> Worker[Evaluation workers]
    UploadQ --> UploadW[Upload worker]
    Worker --> S3[(S3: report files)]
    UploadW --> S3
    Worker --> PG[(PostgreSQL: evaluation and page status)]
    UploadW --> PG
    Worker -->|AMS only| Stream[(Redis Stream)]
    UploadW --> Stream

    Eval -->|3 attempts failed| DLQ[(Dead letter queues)]
    UploadQ -->|attempts failed| DLQ
```

## Evaluation Data Ingestion

```mermaid
graph TD
    Stream[(Redis Stream)] -->|Batches| Consumer[EvaluationConsumer in monitor-server]
    Consumer -->|XACK and XDEL| Stream
    Consumer -->|Rows that keep failing| Dead[(Dead stream)]
    Consumer --> Temp

    subgraph CH [ClickHouse]
        Temp[evaluations_temp: current quarter]
        Final[evaluations: closed quarters]
        Temp -->|refresh every 2 min| LatestTemp[latest_page_evaluations_temp]
        Final -->|materialized view| Latest[latest_page_evaluations]
        LatestTemp --> Views[Latest evaluation per page views]
        Latest --> Views
        Views -->|refresh every 2 to 5 min| Stats[Global, rules and directory statistics]
    end

    Closure([Quarterly closure]) -->|Copy the latest of each page| Final
    Views --> API[Analytics API]
    Stats --> API
```
