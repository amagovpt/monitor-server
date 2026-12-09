import {
  AuditItemDirectory,
  BadgeSummary,
  ComplianceMetrics,
  WebsiteRank,
} from 'src/domains/analytics/types';

export interface DeclarationSummary {
  total: ComplianceMetrics;
  currentYear: ComplianceMetrics;
}

export interface ConformanceSummary {
  declarations: DeclarationSummary;
  badges: BadgeSummary;
}

export interface GlobalStatistics {
  score: number;
  directoriesCount: number;
  websitesCount: number;
  entitiesCount: number;
  pagesCount: number;
  pagesWithoutErrorsCount: number;
  recentPageDate: string;
  oldestPageDate: string;
  topWebsites: WebsiteRank[];
  topBestPractices: AuditItemDirectory[];
  topErrors: AuditItemDirectory[];
  conformanceSummary: ConformanceSummary;
}

export interface WebsiteSearchResult {
  directoryId: number;
  directoryName: string;
  id: number;
  name: string;
  score: number;
  nPages: number;
  declaration: number | null;
  stamp: number | null;
}
