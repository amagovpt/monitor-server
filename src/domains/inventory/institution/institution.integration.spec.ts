import { NotFoundException } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';

import { AuthenticatedUser } from 'src/core/authentication/interfaces/types';
import { createInstitution, createWebsite } from 'test/factories';
import { setupInstitutionHarness } from 'test/harnesses/institution.test-harness';
import { Website } from '../website/website.entity';
import { Institution } from './institution.entity';

describe('Institutions (Postgres)', () => {
  const h = setupInstitutionHarness();

  let author: AuthenticatedUser;
  let editor: AuthenticatedUser;

  beforeAll(async () => {
    author = await h.admin();
    editor = await h.admin();
  });

  const newInstitution = async (data: Partial<Institution> = {}) =>
    (await createInstitution(h.dataSource, data)).id;
  const find = (id: number) => h.dataSource.getRepository(Institution).findOneBy({ id });
  const count = () => h.dataSource.getRepository(Institution).count();

  const create = (dto: { shortName: string; longName: string }) =>
    h.service.createOne(dto, { user: author });
  const update = (id: number, shortName?: string, longName?: string) =>
    h.service.update(id, shortName as string, longName as string, { user: editor });

  const list = (query: object = {}) => h.service.findAll(query as never);
  const ids = async (query: object = {}): Promise<number[]> =>
    (await list(query)).data.map((i: Institution) => i.id);

  describe('findAll', () => {
    it('filters by part of the short or long name', async () => {
      const fct = await newInstitution({ shortName: 'FCT', longName: 'Science Foundation' });
      const ul = await newInstitution({ shortName: 'UL', longName: 'University of Lisbon' });

      expect(await ids({ filters: { shortName: 'FC' } })).toEqual([fct]);
      expect(await ids({ filters: { longName: 'Lisbon' } })).toEqual([ul]);
      expect(await ids({ filters: { searchTerm: 'Found' } })).toEqual([fct]);
      expect(await ids({ filters: { searchTerm: 'UL' } })).toEqual([ul]);
    });

    it('ignores the case when searching by name', async () => {
      const id = await newInstitution({ shortName: 'FCT', longName: 'Science Foundation' });
      await newInstitution({ shortName: 'UL', longName: 'University of Lisbon' });

      expect(await ids({ filters: { shortName: 'fct' } })).toEqual([id]);
      expect(await ids({ filters: { longName: 'SCIENCE' } })).toEqual([id]);
      expect(await ids({ filters: { searchTerm: 'foundation' } })).toEqual([id]);
    });

    it('filters by id and ids', async () => {
      const first = await newInstitution();
      const second = await newInstitution();
      await newInstitution();

      expect(await ids({ filters: { id: second } })).toEqual([second]);
      expect(await ids({ filters: { ids: [first, second] }, sorts: { id: 'ASC' } })).toEqual([
        first,
        second,
      ]);
    });

    it.each(['shortName', 'longName'])('sorts by %s', async (field) => {
      const b = await newInstitution({ [field]: 'Bravo' });
      const a = await newInstitution({ [field]: 'Alpha' });

      expect(await ids({ sorts: { [field]: 'ASC' } })).toEqual([a, b]);
      expect(await ids({ sorts: { [field]: 'DESC' } })).toEqual([b, a]);
    });

    it('sorts by updatedAt', async () => {
      const older = await newInstitution({ updatedAt: new Date('2025-01-01') });
      const newer = await newInstitution({ updatedAt: new Date('2026-01-01') });

      expect(await ids({ sorts: { updatedAt: 'DESC' } })).toEqual([newer, older]);
      expect(await ids({ sorts: { updatedAt: 'ASC' } })).toEqual([older, newer]);
    });

    it('paginates', async () => {
      const created: number[] = [];
      for (let i = 0; i < 3; i++) created.push(await newInstitution());

      const body = await list({ sorts: { id: 'ASC' }, pagination: { limit: 2, page: 2 } });

      expect(body.data.map((i: Institution) => i.id)).toEqual([created[2]]);
      expect(body.meta).toMatchObject({ totalItems: 3, totalPages: 2, currentPage: 2 });
    });
  });

  describe('getOne', () => {
    it('returns the institution', async () => {
      const id = await newInstitution({ shortName: 'FCT' });

      expect(await h.service.getOne(id)).toMatchObject({ id, shortName: 'FCT' });
    });

    it('throws NotFound when it does not exist', async () => {
      await expect(h.service.getOne(999999)).rejects.toThrow(NotFoundException);
    });
  });

  describe('createOne', () => {
    const dto = { shortName: 'FCT', longName: 'Science Foundation' };

    it('stores the institution and who created it', async () => {
      const { id } = await create(dto);

      expect(await find(id)).toMatchObject({ ...dto, createdById: author.id, updatedById: null });
    });

    // The global DbConstraintExceptionFilter turns this error into a 409
    it.each(['shortName', 'longName'] as const)('rejects a repeated %s', async (field) => {
      await newInstitution({ [field]: dto[field] });

      await expect(create(dto)).rejects.toThrow(QueryFailedError);

      expect(await count()).toBe(1);
    });
  });

  describe('update', () => {
    it('changes only the given names and stores who updated it', async () => {
      const id = await newInstitution({ shortName: 'Old', longName: 'Kept' });

      const updated = await update(id, 'New');

      const expected = { id, shortName: 'New', longName: 'Kept', updatedById: editor.id };
      expect(updated).toMatchObject(expected);
      expect(await find(id)).toMatchObject(expected);
    });

    it('rejects the name of another institution', async () => {
      await newInstitution({ shortName: 'Taken' });
      const id = await newInstitution({ shortName: 'Mine', longName: 'Kept' });

      await expect(update(id, 'Taken', 'Kept')).rejects.toThrow(QueryFailedError);

      expect(await find(id)).toMatchObject({ shortName: 'Mine' });
    });

    it('throws NotFound when it does not exist', async () => {
      await expect(update(999999, 'a', 'b')).rejects.toThrow(NotFoundException);

      expect(await count()).toBe(0);
    });
  });

  describe('delete', () => {
    it('removes only that institution', async () => {
      const id = await newInstitution();
      const kept = await newInstitution();

      await h.service.delete(id);

      expect(await find(id)).toBeNull();
      expect(await find(kept)).not.toBeNull();
    });

    it('keeps the websites of the institution, without institution', async () => {
      const institutionId = await newInstitution();
      const website = await createWebsite(h.dataSource, { institutionId });

      await h.service.delete(institutionId);

      expect(await h.dataSource.getRepository(Website).findOneBy({ id: website.id })).toMatchObject(
        { institutionId: null },
      );
    });

    it('does nothing when it does not exist', async () => {
      await newInstitution();

      await h.service.delete(999999);

      expect(await count()).toBe(1);
    });
  });
});
