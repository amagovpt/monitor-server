import { NotFoundException } from '@nestjs/common';
import { Repository } from 'typeorm';

import { AuditStatus } from 'src/common/enums/audit-status.enum';
import { WebsiteDeclaration } from './declaration.entity';
import { WebsiteDeclarationService } from './declaration.service';

describe('WebsiteDeclarationService', () => {
  const manager = { existsBy: jest.fn() };
  const repo = { findOne: jest.fn(), create: jest.fn(), save: jest.fn(), manager };
  const service = new WebsiteDeclarationService(repo as unknown as Repository<WebsiteDeclaration>);
  const date = new Date('2025-03-01T00:00:00Z');
  const upsert = () => service.upsertDeclaration(3, AuditStatus.CONFORME, date, 9);

  /** As loaded from the database. */
  const entity = () => ({
    id: 1,
    websiteId: 3,
    createdById: 2,
    declaration: AuditStatus.PARCIALMENTE_CONFORME,
  });

  beforeEach(() => {
    jest.resetAllMocks();
    manager.existsBy.mockResolvedValue(true);
    repo.create.mockImplementation((data) => ({ ...data }));
    repo.save.mockImplementation((data) => Promise.resolve(data));
  });

  describe('getDeclarationByWebsiteId', () => {
    it('looks up by website', async () => {
      repo.findOne.mockResolvedValue(null);

      expect(await service.getDeclarationByWebsiteId(3)).toBeNull();
      expect(repo.findOne).toHaveBeenCalledWith({ where: { websiteId: 3 } });
    });

    it('does not expose the authors', async () => {
      repo.findOne.mockResolvedValue(entity());

      const result = await service.getDeclarationByWebsiteId(3);

      expect(result).toMatchObject({ id: 1, websiteId: 3 });
      expect(result).not.toHaveProperty('createdById');
    });
  });

  describe('upsertDeclaration', () => {
    it('creates one for the website, with the value, date and author', async () => {
      repo.findOne.mockResolvedValue(null);

      const result = await upsert();

      expect(result).toMatchObject({
        websiteId: 3,
        declaration: AuditStatus.CONFORME,
        declarationDate: date,
      });
      expect(repo.create).toHaveBeenCalledWith({ websiteId: 3, createdById: 9 });
    });

    it('updates the existing one, recording who did it', async () => {
      repo.findOne.mockResolvedValue(entity());

      const result = await upsert();

      expect(result).toMatchObject({
        id: 1,
        declaration: AuditStatus.CONFORME,
        declarationDate: date,
      });
      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({ createdById: 2, updatedById: 9 }),
      );
      expect(repo.create).not.toHaveBeenCalled();
    });
  });

  it('throws NotFound when the website does not exist', async () => {
    manager.existsBy.mockResolvedValue(false);

    await expect(service.getDeclarationByWebsiteId(3)).rejects.toThrow(NotFoundException);
    await expect(upsert()).rejects.toThrow(NotFoundException);
    expect(repo.save).not.toHaveBeenCalled();
  });
});
