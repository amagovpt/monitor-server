export class QueueCountsDTO {
  /** Not started yet, including those waiting to be retried */
  waiting!: number;

  /** Being evaluated now */
  active!: number;

  /** Jobs in the dead letter queue */
  errors!: number;
}

export class QueueMetricsResponseDTO {
  /** AMS evaluations */
  ams!: QueueCountsDTO;

  /** Monitor evaluations */
  monitor!: QueueCountsDTO;

  /** Quarterly AMS evaluations */
  quarterly!: QueueCountsDTO;
}
