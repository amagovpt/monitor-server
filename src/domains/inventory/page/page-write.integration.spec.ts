import { BadRequestException, NotFoundException } from '@nestjs/common';

import { AuthenticatedUser, RoleSlug } from 'src/core/authentication/interfaces/types';
import { AMS, createWebsite, MONITOR, OBSERVATORY } from 'test/factories';
import { setupPageHarness } from 'test/harnesses/page.test-harness';
import { ContextEnum } from '../context/context.enum';
import { Website } from '../website/website.entity';

describe('Pages: writing (Postgres)', () => {
  const h = setupPageHarness();
  const { newPage, pageRow, contextsOf, pagesOf } = h;

  let monitor: AuthenticatedUser;
  let admin: AuthenticatedUser;
  let own: Website;
  let other: Website;

  beforeAll(async () => {
    monitor = await h.actor(RoleSlug.MONITOR, MONITOR);
    admin = await h.actor(RoleSlug.ADMIN, AMS);
  });

  beforeEach(async () => {
    own = await createWebsite(h.dataSource);
    other = await createWebsite(h.dataSource);
  });

  const urlOf = (website: Website, path: string) => `${website.baseUrl}${path}`;
  const urlsOfOwn = async () => (await pagesOf(own.id)).map((p) => p.url);

  describe('create', () => {
    const create = (pagesUrl: string[], user = monitor) =>
      h.service.create(own.id, { pagesUrl }, { user });

    it('creates the pages in the context of the user', async () => {
      const urls = [urlOf(own, '/a'), urlOf(own, '/b')];

      await create(urls);

      const pages = await pagesOf(own.id);
      expect(pages.map((p) => p.url)).toEqual(urls);
      for (const page of pages) {
        expect(await contextsOf(page.id)).toEqual([MONITOR]);
        expect(await pageRow(page.id)).toMatchObject({ created_by_id: monitor.id });
      }
    });

    it('throws NotFound and creates nothing when the website is soft deleted', async () => {
      const deleted = await createWebsite(h.dataSource, { deletedAt: new Date() });

      await expect(
        h.service.create(deleted.id, { pagesUrl: [urlOf(deleted, '/a')] }, { user: monitor }),
      ).rejects.toThrow(NotFoundException);

      expect(await pagesOf(deleted.id)).toEqual([]);
    });

    it('removes repeated urls and fragments', async () => {
      const url = urlOf(own, '/a');

      await create([url, `${url}#top`, url]);

      expect(await urlsOfOwn()).toEqual([url]);
    });

    it('reuses an existing page and adds the context of the user', async () => {
      await create([urlOf(own, '/a')], admin);
      await create([urlOf(own, '/a')]);

      const pages = await pagesOf(own.id);
      expect(pages).toHaveLength(1);
      expect(await contextsOf(pages[0].id)).toEqual([AMS, MONITOR]);
    });

    it('restores a soft deleted page', async () => {
      await create([urlOf(own, '/a')]);
      await h.dataSource.query('UPDATE pages SET deleted_at = now()');

      await create([urlOf(own, '/a')]);

      const pages = await pagesOf(own.id);
      expect(pages).toHaveLength(1);
      expect(await pageRow(pages[0].id)).toMatchObject({ deleted_at: null });
    });

    it('rejects every url when one is from another origin', async () => {
      await expect(create([urlOf(own, '/a'), urlOf(other, '/b')])).rejects.toThrow(
        BadRequestException,
      );

      expect(await urlsOfOwn()).toEqual([]);
    });
  });

  describe('createFromSitemap', () => {
    const upload = (content: string) =>
      h.service.createFromSitemap(own.id, { buffer: Buffer.from(content) } as Express.Multer.File, {
        user: monitor,
      });
    const sitemap = (urls: string[]) =>
      `<?xml version="1.0"?><urlset>${urls.map((u) => `<url><loc>${u}</loc></url>`).join('')}</urlset>`;

    it('imports an xml sitemap and reports what was skipped', async () => {
      const a = urlOf(own, '/a');

      const report = await upload(sitemap([a, a, urlOf(other, '/b'), 'ftp://nope']));

      expect(report).toEqual({
        totalInFile: 4,
        imported: 1,
        skipped: { otherOrigin: 1, invalid: 1, duplicates: 1 },
      });
      const pages = await pagesOf(own.id);
      expect(pages.map((p) => p.url)).toEqual([a]);
      expect(await contextsOf(pages[0].id)).toEqual([MONITOR]);
    });

    it('imports a txt file, ignoring comments and blank lines', async () => {
      const urls = [urlOf(own, '/a'), urlOf(own, '/b')];

      await upload(`# list\n\n${urls.join('\r\n')}\n`);

      expect(await urlsOfOwn()).toEqual(urls);
    });

    it('imports more pages than the size of one batch', async () => {
      await upload(Array.from({ length: 1500 }, (_, i) => urlOf(own, `/p${i}`)).join('\n'));

      expect(await pagesOf(own.id)).toHaveLength(1500);
    });

    it.each([
      ['an empty urlset', sitemap([])],
      ['a sitemap index', '<sitemapindex></sitemapindex>'],
      ['xml that is not a sitemap', '<html></html>'],
      ['too many urls', 'https://a.test/\n'.repeat(50_001)],
    ])('rejects %s', async (_label, content) => {
      await expect(upload(content)).rejects.toThrow(BadRequestException);
    });
  });

  describe('changePageContexts', () => {
    it('replaces the contexts of every given page', async () => {
      const first = await newPage(own.id, { contexts: [AMS] });
      const second = await newPage(other.id, { contexts: [MONITOR, OBSERVATORY] });
      const untouched = await newPage(own.id, { contexts: [AMS] });

      await h.service.changePageContexts([first, second], [ContextEnum.MONITOR, ContextEnum.AMS], {
        user: admin,
      });

      expect(await contextsOf(first)).toEqual([AMS, MONITOR]);
      expect(await contextsOf(second)).toEqual([AMS, MONITOR]);
      expect(await contextsOf(untouched)).toEqual([AMS]);
    });
  });

  describe('toggleObservatoryStatus', () => {
    const toggle = (pageId: number) =>
      h.service.toggleObservatoryStatus(own.id, pageId, { user: admin });
    const flagOf = async (pageId: number) => (await pageRow(pageId))?.is_in_observatory;

    it('toggles the flag on and off', async () => {
      const page = await newPage(own.id, { contexts: [AMS] });

      await toggle(page);
      expect(await flagOf(page)).toBe(true);
      expect(await pageRow(page)).toMatchObject({ updated_by_id: admin.id });

      await toggle(page);
      expect(await flagOf(page)).toBe(false);
    });

    it.each([
      ['is not in the AMS context', () => own, { contexts: [MONITOR] }],
      ['belongs to another website', () => other, { contexts: [AMS] }],
      ['is soft deleted', () => own, { contexts: [AMS], deletedAt: new Date() }],
    ])('throws NotFound and changes nothing when the page %s', async (_label, website, options) => {
      const page = await newPage(website().id, options);

      await expect(toggle(page)).rejects.toThrow(NotFoundException);

      expect(await flagOf(page)).toBe(false);
    });

    it('throws NotFound when the page does not exist', async () => {
      await expect(toggle(999999)).rejects.toThrow(NotFoundException);
    });
  });
});
