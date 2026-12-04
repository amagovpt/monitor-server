import { ForbiddenException, NotFoundException } from '@nestjs/common';

import { DirectoryService } from './directory.service';
import { DirectoryRepository } from './repositories/directory.repository';

describe('DirectoryService', () => {
  const repo = {
    createWithTags: jest.fn(),
    updateWithTags: jest.fn(),
    delete: jest.fn(),
    findManyProjected: jest.fn(),
    findById: jest.fn(),
  };
  const service = new DirectoryService(repo as unknown as DirectoryRepository);
  const context = { user: { id: 1 } } as never;

  /** As loaded from the database, including a column that the DTO does not expose. */
  const entity = { id: 7, name: 'Public', tagMatchingStrategy: 'UNION', createdById: 3 };

  beforeEach(() => jest.resetAllMocks());

  describe.each([
    ['createOne', 'createWithTags', () => service.createOne({ name: 'Public' } as never, context)],
    ['update', 'updateWithTags', () => service.update(7, {} as never, context)],
    ['getDirectory', 'findById', () => service.getDirectory(7)],
  ] as const)('%s', (_name, method, act) => {
    it('returns only the exposed fields', async () => {
      repo[method].mockResolvedValue(entity);

      const result = await act();

      expect(result).toMatchObject({ id: 7, name: 'Public', tagMatchingStrategy: 'UNION' });
      expect(result).not.toHaveProperty('createdById');
    });
  });

  it('createOne and update pass the author to the repository', async () => {
    repo.createWithTags.mockResolvedValue(entity);
    repo.updateWithTags.mockResolvedValue(entity);
    const dto = { name: 'Public' } as never;

    await service.createOne(dto, context);
    await service.update(7, dto, context);

    expect(repo.createWithTags).toHaveBeenCalledWith(dto, 1);
    expect(repo.updateWithTags).toHaveBeenCalledWith(7, dto, 1);
  });

  it('getDirectory throws NotFound when it does not exist', async () => {
    repo.findById.mockResolvedValue(null);

    await expect(service.getDirectory(7)).rejects.toThrow(NotFoundException);
  });

  describe('delete', () => {
    it('removes every id', async () => {
      repo.delete.mockResolvedValue({ affected: 1 });

      await service.delete([1, 2], context);

      expect(repo.delete.mock.calls).toEqual([[1], [2]]);
    });

    it('throws NotFound when nothing is removed', async () => {
      repo.delete.mockResolvedValue({ affected: 0 });

      await expect(service.delete([1], context)).rejects.toThrow(NotFoundException);
    });
  });

  describe('findAll', () => {
    it('passes the filters, pagination and user to the repository', async () => {
      const filters = { name: 'a' };
      const pagination = { page: 2, limit: 5 };

      await service.findAll({ filters, pagination } as never, context);

      expect(repo.findManyProjected).toHaveBeenCalledWith(
        { filters, sortings: {}, pagination, securityContext: context },
        ['id', 'name', 'isInObservatory', 'tagMatchingStrategy', 'createdAt', 'updatedAt'],
      );
    });

    it('passes the sorts of the query to the repository', async () => {
      const sorts = { id: 'DESC' };

      await service.findAll({ sorts } as never, context);

      expect(repo.findManyProjected).toHaveBeenCalledWith(
        expect.objectContaining({ sortings: sorts }),
        expect.anything(),
      );
    });

    it('is forbidden without an authenticated user', async () => {
      await expect(service.findAll({} as never, {} as never)).rejects.toThrow(ForbiddenException);

      expect(repo.findManyProjected).not.toHaveBeenCalled();
    });
  });
});
