import { EvaluationDTO } from './evaluation.dto';

export class EvaluationListResponseDTO {
  data!: EvaluationDTO[];

  /** Total of evaluations that match the filters, regardless of the page requested */
  count!: number;
}
