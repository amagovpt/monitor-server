import { AuditStatus } from 'src/common/enums/audit-status.enum';
import { StampLevel } from 'src/domains/compliance/stamp/enums/stamp-level.enum';

export type WebsiteInfo = {
  id: number;
  Name: string;
  url: string;
  entidade: string;
  selo: string;
  data_selo: string;
  declaracao: string;
  data_declaracao: string;
  url_observatorio: string;
};
export interface StampRow {
  id: number;
  Name: string;
  url: string;
  entidade: string;
  selo: StampLevel;
  data_selo: string;
  declaracao: AuditStatus;
  data_declaracao: string;
  id_diretorio: number;
}

/** Portuguese names of the stored values, as published to the clients. */
export const STAMP_MAP: Record<StampLevel, string> = {
  [StampLevel.NONE]: 'Sem selo',
  [StampLevel.BRONZE]: 'Bronze',
  [StampLevel.SILVER]: 'Prata',
  [StampLevel.GOLD]: 'Ouro',
};

export const DECLARATION_MAP: Record<AuditStatus, string> = {
  [AuditStatus.NAO_CONFORME]: 'Não conforme',
  [AuditStatus.PARCIALMENTE_CONFORME]: 'Parcialmente conforme',
  [AuditStatus.CONFORME]: 'Conforme',
};
