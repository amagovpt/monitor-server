import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

import { User } from 'src/domains/identity/user/user.entity';
import { Page } from 'src/domains/inventory/page/page.entity';
import { Evaluation } from 'src/domains/audit-engine/evaluation/entities/evaluation.entity';

export enum EvaluationUploadStatus {
  PENDING = 'PENDING',
  PROCESSING = 'PROCESSING',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
}

/** A report sent by the AccessMonitor extension: the request, not the evaluation it creates. */
@Entity('evaluation_uploads')
@Index('IDX_evaluation_uploads_page', ['pageId', 'createdAt'])
export class EvaluationUpload {
  /** Set by the application: it is part of the S3 path, written before the row */
  @PrimaryColumn({ type: 'uuid', primaryKeyConstraintName: 'PK_evaluation_uploads' })
  id: string;

  @Column({ name: 'page_id', type: 'int' })
  pageId: number;

  @Column({ name: 'created_by_id', type: 'int', nullable: true })
  createdById: number | null;

  @Column({ name: 's3_path', type: 'varchar', length: 255 })
  s3Path: string;

  @Column({
    type: 'enum',
    enum: EvaluationUploadStatus,
    default: EvaluationUploadStatus.PENDING,
  })
  status: EvaluationUploadStatus;

  @Column({ name: 'error_message', type: 'varchar', length: 255, nullable: true })
  errorMessage: string | null;

  /** Only once completed. The evaluation may be removed later, by the quarter closure */
  @Column({ name: 'evaluation_id', type: 'int', nullable: true })
  evaluationId: number | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @ManyToOne(() => Page, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'page_id', foreignKeyConstraintName: 'FK_evaluation_uploads_page' })
  page: Page;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'created_by_id', foreignKeyConstraintName: 'FK_evaluation_uploads_user' })
  createdBy: User | null;

  @ManyToOne(() => Evaluation, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'evaluation_id',
    foreignKeyConstraintName: 'FK_evaluation_uploads_evaluation',
  })
  evaluation: Evaluation | null;
}
