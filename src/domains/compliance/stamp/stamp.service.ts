import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { plainToInstance } from 'class-transformer';
import { IsNull, Repository } from 'typeorm';

import { Website } from 'src/domains/inventory/website/website.entity';
import { StampLevel } from './enums/stamp-level.enum';
import { StampResponseDTO } from './dto/stamp-response.dto';
import { WebsiteStamp } from './stamp.entity';

@Injectable()
export class WebsiteStampService {
  constructor(
    @InjectRepository(WebsiteStamp)
    private readonly stampRepo: Repository<WebsiteStamp>,
  ) {}

  /** `null` when the website has no stamp yet. */
  async getStampByWebsiteId(websiteId: number): Promise<StampResponseDTO | null> {
    await this.assertWebsiteExists(websiteId);
    const stamp = await this.stampRepo.findOne({ where: { websiteId } });

    return stamp && this.toResponse(stamp);
  }

  async upsertStamp(
    websiteId: number,
    status: StampLevel,
    stampDate: Date,
    userId: number,
  ): Promise<StampResponseDTO> {
    await this.assertWebsiteExists(websiteId);

    const existing = await this.stampRepo.findOne({ where: { websiteId } });
    const stamp = existing ?? this.stampRepo.create({ websiteId, createdById: userId });
    if (existing) {
      stamp.updatedById = userId;
    }
    stamp.stamp = status;
    stamp.stampDate = stampDate;

    return this.toResponse(await this.stampRepo.save(stamp));
  }

  /** Soft-deleted websites count as non-existent. */
  private async assertWebsiteExists(websiteId: number): Promise<void> {
    const website = { id: websiteId, deletedAt: IsNull() };
    if (!(await this.stampRepo.manager.existsBy(Website, website))) {
      throw new NotFoundException(`Website with id ${websiteId} not found.`);
    }
  }

  private toResponse(stamp: WebsiteStamp): StampResponseDTO {
    return plainToInstance(StampResponseDTO, stamp, { excludeExtraneousValues: true });
  }
}
