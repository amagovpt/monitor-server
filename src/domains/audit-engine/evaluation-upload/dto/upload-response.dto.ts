import { EvaluationUpload, EvaluationUploadStatus } from '../evaluation-upload.entity';

export class UploadResponseDTO {
  uploadId!: string;

  status!: EvaluationUploadStatus;

  /** Why it failed, when it did */
  errorMessage!: string | null;

  /** The evaluation created, once completed. It may be removed later by the quarter closure */
  evaluationId!: number | null;

  createdAt!: Date;

  updatedAt!: Date;

  /** Only what the client needs: not the S3 path, nor who sent it */
  static from(upload: EvaluationUpload): UploadResponseDTO {
    return {
      uploadId: upload.id,
      status: upload.status,
      errorMessage: upload.errorMessage,
      evaluationId: upload.evaluationId,
      createdAt: upload.createdAt,
      updatedAt: upload.updatedAt,
    };
  }
}
