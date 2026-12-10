import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CrawlerStatus, CrawlerWebsite } from './entities/crawler-website.entity';
import { CrawlerWebsiteRepository } from './crawler-website.repository';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import {
  CrawlWebsiteResponseDTO,
  CrawlWebsitesResponseDTO,
} from './dto/crawler-website-response.dto';
import { plainToInstance } from 'class-transformer';
import { EventEmitter2 } from 'eventemitter2';
import { CrawlerRequestDTO } from './dto/request/cralwer-request.dto';
import { BaseService } from 'src/common/services/base.service';
import { SecurityContext } from 'src/core/authorization/SecurityContext';
import { RoleSlug } from 'src/core/authentication/interfaces/types';
import { In } from 'typeorm/find-options/operator/In.js';
import { FgaService } from 'src/core/authorization/fga.service';
import { InjectRepository } from '@nestjs/typeorm';
import { Website } from 'src/domains/inventory/website/website.entity';
import { PageService } from 'src/domains/inventory/page/page.service';
import { IsNull, Repository } from 'typeorm';

/** A crawl started longer ago than this, with no job left, is considered stuck. */
export const CRAWL_STUCK_AFTER_MS = 10 * 60 * 1000;

const crawlJobId = (websiteId: number) => `crawl-job-${websiteId}`;

@Injectable()
export class CrawlerWebsiteService extends BaseService {
  constructor(
    private readonly crawlerWebsiteRepository: CrawlerWebsiteRepository,
    @InjectRepository(Website)
    private readonly websiteRepository: Repository<Website>,
    private readonly eventEmitter: EventEmitter2,
    private readonly fgaService: FgaService,
    private readonly pageService: PageService,

    @InjectQueue('crawl-queue-private') readonly crawlQueuePrivate: Queue,
    @InjectQueue('crawl-queue-public') readonly crawlQueuePublic: Queue,
  ) {
    super('CrawlerWebsiteService');
  }

  async findOne(dto: number, securityContext: SecurityContext): Promise<CrawlWebsiteResponseDTO> {
    const crawlWebsite = await this.crawlerWebsiteRepository.findById(dto);
    if (!crawlWebsite) {
      throw new NotFoundException('Crawl website not found');
    }
    return plainToInstance(CrawlWebsiteResponseDTO, crawlWebsite, {
      excludeExtraneousValues: true,
      enableImplicitConversion: true,
    });
  }

  async getMany(
    query: CrawlerRequestDTO,
    securityContext: SecurityContext,
  ): Promise<CrawlWebsitesResponseDTO> {
    const sortings = query.sorts?.sort;
    const filters = query.filters;
    const pagination = query.pagination;
    const queryArgs = {
      sortings: sortings ? sortings : {},
      filters,
      pagination,
      securityContext,
    };
    const websitesCrawled = await this.crawlerWebsiteRepository.getAllCrawlersWebsites(queryArgs);
    return plainToInstance(CrawlWebsitesResponseDTO, websitesCrawled, {
      excludeExtraneousValues: false,
      enableImplicitConversion: false,
    });
  }

  async deleteMany(securityContext: SecurityContext, crawlerIds: number[]): Promise<void> {
    if (!crawlerIds || crawlerIds.length === 0) {
      return;
    }
    const allowed = await this.authorizedCrawlerIds(securityContext, crawlerIds);
    await this.crawlerWebsiteRepository.deleteCrawlers(allowed);
  }

  /**
   * Among the given crawls, those of the context of the user on websites the user may edit.
   * Refuses when there is none.
   */
  private async authorizedCrawlerIds(
    securityContext: SecurityContext,
    crawlerIds: number[],
  ): Promise<number[]> {
    const crawlers = await this.crawlerWebsiteRepository.findCrawlersOfContext(
      crawlerIds,
      securityContext,
    );
    const authorizedWebsiteIds = await this.fgaService.filterAuthorizedIds(
      `user:${securityContext.user.id}`,
      'website',
      crawlers.map((crawler) => crawler.websiteId),
      ['can_manage', 'can_edit'],
    );
    const allowed = crawlers.filter((crawler) => authorizedWebsiteIds.includes(crawler.websiteId));
    if (allowed.length === 0) {
      this.logger.warn(
        `UserId: ${securityContext.user.id} has no access to any of the crawls: ${crawlerIds.join(', ')}`,
      );
      throw new ForbiddenException('User has no authorization to the provided crawl IDs');
    }
    return allowed.map((crawler) => crawler.id);
  }

  async delete(websiteId: number): Promise<boolean> {
    try {
      const result = await this.crawlerWebsiteRepository.delete(websiteId);
      return (result?.affected ?? 0) > 0;
    } catch (err) {
      return false;
    }
  }

  async crawlWebsites(
    securityContext: SecurityContext,
    websitesId: number[],
    options?: {
      maxDepth?: number;
      maxPages?: number;
      waitJS?: number;
      tag?: number;
    },
  ): Promise<void> {
    if (websitesId.length === 0) {
      this.logger.warn(
        `No valid website IDs provided for userId: ${securityContext.user.id}. Provided IDs: ${websitesId.join(', ')}`,
      );
      throw new BadRequestException('No valid website IDs provided');
    }

    const authorizedIds = await this.fgaService.filterAuthorizedIds(
      `user:${securityContext.user.id}`,
      'website',
      websitesId,
      ['can_manage', 'can_edit'],
    );
    if (authorizedIds.length === 0) {
      this.logger.warn(
        `UserId: ${securityContext.user.id} has no authorized website IDs. Provided IDs: ${websitesId.join(', ')}`,
      );
      throw new ForbiddenException('User has no authorization to the provided website IDs');
    }

    const websiteObjs = await this.websiteRepository.findBy({
      id: In(authorizedIds),
      deletedAt: IsNull(),
    });
    if (websiteObjs.length === 0) {
      throw new BadRequestException('No active websites to crawl');
    }

    const queue =
      securityContext.user.role_slug === RoleSlug.ADMIN
        ? this.crawlQueuePrivate
        : this.crawlQueuePublic;

    const free = await this.takeFreeWebsites(
      websiteObjs.map((w) => w.id),
      securityContext,
      queue,
    );
    if (free.size === 0) return;

    const entities = websiteObjs
      .filter((w) => free.has(w.id))
      .map((obj) => {
        const newCrawlWebsite = new CrawlerWebsite();
        newCrawlWebsite.websiteId = obj.id;
        newCrawlWebsite.baseUrl = obj.baseUrl;
        newCrawlWebsite.createdById = securityContext.user.id;
        return newCrawlWebsite;
      });

    const savedCrawls = await this.crawlerWebsiteRepository.saveManyCrawlWebsites(
      entities,
      securityContext,
    );

    const jobs = savedCrawls.map((crawl) => ({
      name: 'crawl-job',
      data: {
        crawlerId: crawl.id,
        websiteId: crawl.websiteId,
        baseUrl: crawl.baseUrl,
        userId: securityContext.user.id,
        ...options,
      },
      opts: {
        jobId: crawlJobId(crawl.websiteId),
        removeOnComplete: true,
        removeOnFail: true,
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 1000,
        },
      },
    }));

    await queue.addBulk(jobs);

    this.eventEmitter.emit(
      'crawler.created',
      securityContext.user,
      savedCrawls.map((c) => c.id),
    );
    this.logger.log(
      `Crawl jobs added to queue for userId: ${securityContext.user.id} with crawlWebsiteIds: ${savedCrawls.map((c) => c.id).join(', ')}`,
    );
  }

  async crawlWebsitesTags(
    securityContext: SecurityContext,
    tagsIds: number[],
    options?: {
      maxDepth?: number;
      maxPages?: number;
      waitJS?: number;
      tag?: number;
    },
  ): Promise<void> {
    this.logger.log(
      `Initiating crawl for userId: ${securityContext.user.id} with tags: ${tagsIds.join(', ')} and options: ${JSON.stringify(options)}`,
    );

    if (tagsIds.length === 0) {
      this.logger.warn(
        `No valid tag IDs provided for userId: ${securityContext.user.id}. Provided IDs: ${tagsIds.join(', ')}`,
      );
      throw new BadRequestException('No valid tag IDs provided');
    }
    const websiteObjs = await this.crawlerWebsiteRepository.getWebsitesIdsByTags(tagsIds);

    const queue = this.crawlQueuePrivate;
    const free = await this.takeFreeWebsites(
      websiteObjs.map((w) => w.id),
      securityContext,
      queue,
    );
    if (free.size === 0) return;

    const entities = websiteObjs
      .filter((w) => free.has(w.id))
      .map((obj) => {
        const newCrawlWebsite = new CrawlerWebsite();
        newCrawlWebsite.websiteId = obj.id;
        newCrawlWebsite.baseUrl = obj.base_url;
        newCrawlWebsite.createdById = securityContext.user.id;
        return newCrawlWebsite;
      });

    const savedCrawls = await this.crawlerWebsiteRepository.saveManyCrawlWebsites(
      entities,
      securityContext,
    );

    const jobs = savedCrawls.map((crawl) => ({
      name: 'crawl-job',
      data: {
        crawlerId: crawl.id,
        websiteId: crawl.websiteId,
        baseUrl: crawl.baseUrl,
        userId: securityContext.user.id,
        ...options,
      },
      opts: {
        jobId: crawlJobId(crawl.websiteId),
        removeOnComplete: true,
        removeOnFail: true,
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 1000,
        },
      },
    }));

    await queue.addBulk(jobs);

    this.eventEmitter.emit(
      'crawler.created',
      securityContext.user,
      savedCrawls.map((c) => c.id),
    );
    this.logger.log(
      `Crawl jobs added to queue for userId: ${securityContext.user.id} with crawlWebsiteIds: ${savedCrawls.map((c) => c.id).join(', ')}`,
    );
  }

  /**
   * The websites that can be crawled now: no job in the queue and no crawl started recently.
   * Unfinished crawls left behind for them are marked as failed.
   */
  private async takeFreeWebsites(
    websiteIds: number[],
    securityContext: SecurityContext,
    queue: Queue,
  ): Promise<Set<number>> {
    if (websiteIds.length === 0) return new Set();

    const open = await this.crawlerWebsiteRepository.findOpenCrawls(websiteIds, securityContext);
    const stuckBefore = Date.now() - CRAWL_STUCK_AFTER_MS;
    const free = new Set<number>();

    for (const websiteId of websiteIds) {
      const startedRecently = open.some(
        (crawl) =>
          crawl.websiteId === websiteId &&
          crawl.status === CrawlerStatus.PROCESSING &&
          !!crawl.startedAt &&
          crawl.startedAt.getTime() > stuckBefore,
      );
      // A job still in the queue would make BullMQ drop a new one with the same id
      if (startedRecently || (await queue.getJob(crawlJobId(websiteId)))) continue;
      free.add(websiteId);
    }

    await this.crawlerWebsiteRepository.failOpenCrawls(
      open.filter((crawl) => free.has(crawl.websiteId)).map((crawl) => crawl.id),
    );

    return free;
  }

  async importCrawlers(securityContext: SecurityContext, crawlerIds: number[]): Promise<void> {
    if (!crawlerIds || crawlerIds.length === 0) {
      return;
    }
    const allowed = await this.authorizedCrawlerIds(securityContext, crawlerIds);
    const crawled = await this.crawlerWebsiteRepository.findCrawledPages(allowed, securityContext);

    const urlsByWebsite = new Map<number, string[]>();
    for (const { websiteId, url } of crawled) {
      const urls = urlsByWebsite.get(websiteId);
      if (urls) urls.push(url);
      else urlsByWebsite.set(websiteId, [url]);
    }

    // As when importing selected pages: existing ones are restored and get the context
    for (const [websiteId, urls] of urlsByWebsite) {
      await this.pageService.importPages(securityContext, websiteId, urls);
    }
  }
}
