import 'reflect-metadata';
import { existsSync } from 'fs';
import { DataSource } from 'typeorm';
import { Website } from './domains/inventory/website/website.entity';
import { Page } from './domains/inventory/page/page.entity';
import { User } from './domains/identity/user/user.entity';
import { Tag } from './domains/inventory/tag/tag.entity';
import { Directory } from './domains/inventory/directory/directory.entity';
import { AccessibilityStatement } from './domains/compliance/accessibility-statement/entities/accessibility-statement.entity';
import { CrawlerWebsite } from './domains/audit-engine/discovery/crawler-website/entities/crawler-website.entity';
import { CrawlerPage } from './domains/audit-engine/discovery/crawler-page/crawler-page.entity';
import { EvaluationsQuarterClosure } from './domains/audit-engine/evaluation/entities/evaluations-quarter.entity';
import { Role } from './domains/identity/role/roles.entity';
import { Evaluation } from './domains/audit-engine/evaluation/entities/evaluation.entity';
import { ManualEvaluation } from './domains/audit-engine/manual-evaluation/manual-evaluation.entity';
import { Outbox } from './core/outbox/outbox.entity';
import { Team } from './domains/identity/team/team.entity';
import { WebsiteStamp } from './domains/compliance/stamp/stamp.entity';
import { WebsiteDeclaration } from './domains/compliance/declaration/declaration.entity';
import { Context } from './domains/inventory/context/context.entity';
import { Institution } from './domains/inventory/institution/institution.entity';
import { TeamWebsites } from './domains/allocations/relations/team-websites/team-websites.entity';
import { UserWebsite } from './domains/allocations/relations/user-websites/user-websites.entity';
import { TeamMembers } from './domains/allocations/relations/team-members/team-members.entity';
import { TagWebsite } from './domains/allocations/relations/tag-websites/tag-website.entity';
import { CrawlerContext } from './domains/audit-engine/discovery/crawler-website/entities/contexts-crawler.entity';
import { PageContext } from './domains/inventory/page/page-contexts.entity';
import { EvaluationContext } from './domains/audit-engine/evaluation/entities/contexts-evaluation.entity';
import { EvaluationArtifact } from './domains/audit-engine/evaluation/entities/evaluation-artifacts.entity';
import { EvaluationUpload } from 'src/domains/audit-engine/evaluation-upload/evaluation-upload.entity';

const isProduction = process.env.NODE_ENV === 'production';

// Only used by the migration commands, which do not go through the application's ConfigModule:
// same env file and same variables. What is already set in the environment wins.
const envFile = `.env.${isProduction ? 'prod' : 'dev'}`;
if (existsSync(envFile)) process.loadEnvFile(envFile);

const REQUIRED = ['DB_HOST', 'DB_PORT', 'DB_USERNAME', 'DB_PASSWORD', 'DB_DATABASE'];
const missing = REQUIRED.filter((name) => !process.env[name]);
if (missing.length) {
  throw new Error(
    `Missing database variables: ${missing.join(', ')}. Set them in ${envFile} or in the environment.`,
  );
}

export const AppDataSource = new DataSource({
  type: 'postgres',
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  username: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_DATABASE,
  entities: [
    Role,
    User,
    Team,
    TeamMembers,
    Context,
    Website,
    WebsiteStamp,
    WebsiteDeclaration,
    TeamWebsites,
    UserWebsite,
    Page,
    Tag,
    TagWebsite,
    Evaluation,
    ManualEvaluation,
    Directory,
    Institution,
    CrawlerWebsite,
    CrawlerPage,
    AccessibilityStatement,
    Outbox,
    CrawlerContext,
    PageContext,
    EvaluationContext,
    EvaluationArtifact,
    EvaluationUpload,
    EvaluationsQuarterClosure,
  ],
  migrations: [isProduction ? __dirname + '/migrations/*.js' : 'src/migrations/*.ts'],
  synchronize: false,
  logging: !isProduction,
});
