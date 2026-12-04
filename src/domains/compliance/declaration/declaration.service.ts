import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { plainToInstance } from 'class-transformer';
import { IsNull, Repository } from 'typeorm';

import { Website } from 'src/domains/inventory/website/website.entity';
import { AuditStatus } from 'src/common/enums/audit-status.enum';
import { DeclarationResponseDTO } from './dto/declaration-response.dto';
import { WebsiteDeclaration } from './declaration.entity';

@Injectable()
export class WebsiteDeclarationService {
  constructor(
    @InjectRepository(WebsiteDeclaration)
    private readonly declarationRepo: Repository<WebsiteDeclaration>,
  ) {}

  /** `null` when the website has no declaration yet. */
  async getDeclarationByWebsiteId(websiteId: number): Promise<DeclarationResponseDTO | null> {
    await this.assertWebsiteExists(websiteId);
    const declaration = await this.declarationRepo.findOne({ where: { websiteId } });

    return declaration && this.toResponse(declaration);
  }

  async upsertDeclaration(
    websiteId: number,
    status: AuditStatus,
    declarationDate: Date,
    userId: number,
  ): Promise<DeclarationResponseDTO> {
    await this.assertWebsiteExists(websiteId);

    const existing = await this.declarationRepo.findOne({ where: { websiteId } });
    const declaration = existing ?? this.declarationRepo.create({ websiteId, createdById: userId });
    if (existing) {
      declaration.updatedById = userId;
    }
    declaration.declaration = status;
    declaration.declarationDate = declarationDate;

    return this.toResponse(await this.declarationRepo.save(declaration));
  }

  /** Soft-deleted websites count as non-existent. */
  private async assertWebsiteExists(websiteId: number): Promise<void> {
    const website = { id: websiteId, deletedAt: IsNull() };
    if (!(await this.declarationRepo.manager.existsBy(Website, website))) {
      throw new NotFoundException(`Website with id ${websiteId} not found.`);
    }
  }

  private toResponse(declaration: WebsiteDeclaration): DeclarationResponseDTO {
    return plainToInstance(DeclarationResponseDTO, declaration, { excludeExtraneousValues: true });
  }
}
