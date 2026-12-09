import { Directory } from './directory.entity';

/** A row of the list of directories. */
export type DirectoryWithAvgScore = Pick<
  Directory,
  'id' | 'name' | 'isInObservatory' | 'tagMatchingStrategy' | 'createdAt' | 'updatedAt'
> & {
  /** Average of the scores of the websites of the directory. NULL when none has a score. */
  avgScore: number | null;
};
