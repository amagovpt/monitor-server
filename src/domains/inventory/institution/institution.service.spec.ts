import { NotFoundException } from '@nestjs/common';

import { Institution } from './institution.entity';
import { InstitutionRepository } from './institution.repository';
import { InstitutionService } from './institution.service';

describe('InstitutionService', () => {
  const repository = {
    findMany: jest.fn(),
    findById: jest.fn(),
    findOneBy: jest.fn(),
    save: jest.fn(),
    update: jest.fn(),
    deleteInstitution: jest.fn(),
  };
  const service = new InstitutionService(repository as unknown as InstitutionRepository);

  const context = { user: { id: 42 } } as never;

  beforeEach(() => jest.resetAllMocks());

  describe('findAll', () => {
    it('queries with empty filters, sortings and pagination by default', async () => {
      await service.findAll({} as never);

      expect(repository.findMany).toHaveBeenCalledWith({
        filters: {},
        sortings: {},
        pagination: {},
      });
    });

    it('maps sorts to sortings and returns the result of the repository', async () => {
      const result = { data: [], meta: {} };
      repository.findMany.mockResolvedValue(result);
      const filters = { searchTerm: 'a' };
      const sorts = { shortName: 'ASC' as const };
      const pagination = { page: 2, limit: 5 };

      await expect(service.findAll({ filters, sorts, pagination } as never)).resolves.toBe(result);

      expect(repository.findMany).toHaveBeenCalledWith({ filters, sortings: sorts, pagination });
    });
  });

  describe('getOne', () => {
    it('returns the institution', async () => {
      const institution = { id: 1 };
      repository.findById.mockResolvedValue(institution);

      await expect(service.getOne(1)).resolves.toBe(institution);

      expect(repository.findById).toHaveBeenCalledWith(1);
    });

    it('throws NotFound when it does not exist', async () => {
      repository.findById.mockResolvedValue(null);

      await expect(service.getOne(1)).rejects.toThrow(NotFoundException);
    });
  });

  it('createOne saves an Institution with the names and its author', async () => {
    await service.createOne({ shortName: 'FCT', longName: 'Foundation', id: 9 } as never, context);

    const [saved] = repository.save.mock.calls[0];
    expect(saved).toBeInstanceOf(Institution);
    expect(saved).toEqual({ shortName: 'FCT', longName: 'Foundation', createdById: 42 });
  });

  it('update delegates the new names and the author to the repository', async () => {
    await service.update(1, 'FCT', 'Foundation', context);

    expect(repository.update).toHaveBeenCalledWith(1, {
      shortName: 'FCT',
      longName: 'Foundation',
      updatedById: 42,
    });
  });

  it('delete delegates to the repository', async () => {
    await service.delete(1);

    expect(repository.deleteInstitution).toHaveBeenCalledWith(1);
  });

  it('findByProperties delegates to the repository', async () => {
    await service.findByProperties({ shortName: 'FCT' });

    expect(repository.findOneBy).toHaveBeenCalledWith({ shortName: 'FCT' });
  });
});
