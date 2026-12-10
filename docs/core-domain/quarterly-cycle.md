# Quarterly cycle (AMS)

Each quarter ends with one kept evaluation per AMS page. Three things happen, in this order.

| When (Europe/Lisbon)                                    | What                                               | Code                                            |
| ------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------- |
| 14 March, June, September, December, 02:00 (by default) | Global evaluation of the AMS pages                 | `QuarterlyEvaluationService`                    |
| From then until the quarter ends                        | Users remove the evaluations they do not want kept | evaluation removal endpoint                     |
| 1 January, April, July, October, 02:00                  | Closure of the previous quarter                    | `QuarterReportService`, `QuarterClosureService` |

Monitor evaluations are not part of this cycle: they are neither re-evaluated, frozen nor removed.

```mermaid
sequenceDiagram
    autonumber
    participant Cron
    participant Server as monitor-server
    participant Queues as Quarterly queues
    participant Worker as monitor-evaluations
    participant PG as PostgreSQL
    participant CH as ClickHouse
    actor AMS as AMS users

    Note over Cron,AMS: Day 14 of the last month
    Cron->>Server: dispatchAmsEvaluation()
    Server->>PG: Open the run record (type EVALUATION)
    Server->>Queues: One job per active website with AMS pages
    Server->>PG: Run IN_PROGRESS
    Server->>AMS: global-evaluation:started
    Queues->>Worker: Page jobs
    Worker->>PG: Evaluations and page status
    loop Every 5 minutes
        Server->>Queues: Anything left in both queues?
    end
    Server->>PG: Run COMPLETED
    Server->>AMS: global-evaluation:finished

    Note over Cron,AMS: Users choose what is kept by removing evaluations

    Note over Cron,AMS: Day 1 of the next quarter
    Cron->>Server: Create the record (type CLOSURE) and the outbox message
    Server->>PG: Select the candidates
    Server->>CH: Copy the latest of each page to evaluations and mark them migrated
    Server->>PG: Freeze the latest, remove the older ones, closure COMPLETED
```

## Configuration

Both scheduled tasks are **off by default** and have to be enabled in each environment that runs them.

| Variable                       | Controls                                               | Default             |
| ------------------------------ | ------------------------------------------------------ | ------------------- |
| `QUARTERLY_EVALUATION_ENABLED` | the scheduled global evaluation                        | `false`             |
| `QUARTERLY_EVALUATION_CRON`    | when it runs (cron expression, Europe/Lisbon)          | `0 2 14 3,6,9,12 *` |
| `QUARTERLY_CLOSURE_ENABLED`    | the scheduled closure, on the first day of the quarter | `false`             |

- The application does not start with an invalid expression or flag, and logs at start-up whether each
  task is enabled and when it runs next.
- The flags only control the schedules. An administrator can still start a global evaluation.
- The closure is not done quarter by quarter: enabled after some time off, it keeps one evaluation per
  page of **everything** not yet closed and removes the rest.

## Global evaluation

The same run is started by the cron and by the `GLOBAL` trigger of `POST /evaluations`, which requires
`can_manage_users` on `role:ams`.

- Only websites that are not deleted and have AMS pages that are neither deleted nor archived.
- It uses its own queues (`quarterly-ams-page-dispatch`, `evaluation-queue-quarterly-ams` and its DLQ),
  so that it does not hold back the evaluations users ask for. The processing is the private one.
- Worker concurrency: `QUARTERLY_WORKER_CONCURRENCY`, 2 by default.
- A cron run has no user, so its evaluations have no `created_by_id`.
- A trigger while a run is under way reuses that run. No second record or `started` event.

### Events

Sent to the AMS group. There are no events per page for this run.

| Event                        | Payload                                                                  |
| ---------------------------- | ------------------------------------------------------------------------ |
| `global-evaluation:started`  | `event`, `runId`, `quarter`, `websites`                                  |
| `global-evaluation:finished` | `event`, `runId`, `quarter`, `evaluatedPages`, `startedAt`, `finishedAt` |

`finished` is sent when both queues have nothing waiting, active, delayed, prioritized or waiting for
children, checked every 5 minutes. It means that the work ended, not that every page succeeded:
failed pages stay `FAILED`. `evaluatedPages` counts the pages with a scored AMS evaluation created
since the run started, including those evaluated meanwhile through other queues.

## Closure

**Candidates:** evaluations that belong to AMS, are not frozen, and have both `created_at` and
`evaluation_date` before 00:00 of the first day of the quarter in which the closure record was created.

For each page:

| Candidate                      | Outcome                                                        |
| ------------------------------ | -------------------------------------------------------------- |
| The latest                     | copied to `evaluations` in ClickHouse, marked migrated, frozen |
| Older, only AMS                | removed, with its files and analytics rows                     |
| Older, also in another context | left as it is                                                  |

Evaluations from the start of the quarter onwards are not touched.

ClickHouse is written first: if it fails, nothing is frozen or removed, the record is marked `FAILED`
with the error message, and the closure can safely run again.

> **The closure is destructive.** Any AMS evaluation without `frozen_at` and older than the quarter is a
> candidate, including imported history. Freeze what must be kept before the first run.

## Records

Both kinds are in `quarterly_evaluations_closure`, told apart by `type`.

| Column                  | `EVALUATION`                                    | `CLOSURE`            |
| ----------------------- | ----------------------------------------------- | -------------------- |
| `quarter`               | quarter in which it started                     | quarter being closed |
| `status`                | `PENDING`, `IN_PROGRESS`, `COMPLETED`, `FAILED` | same                 |
| `evaluations_processed` | pages evaluated                                 | evaluations frozen   |

## Deployment

1. Run the database migrations: `quarterly_evaluations_closure.type`, `outbox.started_at` and
   `page_contexts.started_at`. Both applications use the last one.
2. Deploy `monitor-evaluations`, which consumes the new queue.
3. Set the flags above and deploy `monitor-server`.

The frontend has to handle the two `global-evaluation:*` events.

## Known limitations

- The crons run in every server instance. With more than one, the closure would create one record per instance.
- A closure that fails has no endpoint to start it again.
- Frozen evaluations removed before the removal covered the final tables still have rows there.
- Metrics rollback runs after 2 minutes: if ClickHouse is down longer, buffered rows may be
  inserted afterwards.
- The quarterly dead letter queue has no consumer, so no `evaluation:failed` event is sent.
- There is no way to ask how many pages are left in a run.
- The full path between server and worker has not been tested end to end.
