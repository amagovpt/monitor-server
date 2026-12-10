# Data Pipelines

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
