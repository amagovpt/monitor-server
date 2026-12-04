import { NotFoundException } from '@nestjs/common';

import { AccessibilityStatementRepository } from './accessibility-statement.repository';
import { AccessibilityStatementService } from './accessibility-statement.service';
import { State } from './state';

describe('AccessibilityStatementService', () => {
  const repo = { findOneBy: jest.fn(), save: jest.fn() };
  const service = new AccessibilityStatementService(
    repo as unknown as AccessibilityStatementRepository,
  );
  const dto = {
    websiteId: '3',
    conformance: 'conformant',
    evidence: 'Report',
    seal: 'gold',
    statementDate: new Date('2025-03-01T00:00:00Z'),
  };

  beforeEach(() => {
    jest.resetAllMocks();
    repo.findOneBy.mockResolvedValue(null);
    repo.save.mockImplementation((data) => Promise.resolve(data));
  });

  it('throws NotFound for an unknown statement', async () => {
    await expect(service.findById(9)).rejects.toThrow(NotFoundException);
  });

  it.each([
    ['conformance and date', dto, State.completeStatement],
    ['no date', { ...dto, statementDate: undefined }, State.incompleteStatement],
    ['no conformance', { ...dto, conformance: '' }, State.incompleteStatement],
    ['neither', { ...dto, conformance: '', statementDate: undefined }, State.possibleStatement],
  ])('sets the state from the content: %s', async (_case, data, state) => {
    expect(await service.upsertStatement(data as never)).toMatchObject({ websiteId: 3, state });
  });

  it('does not save again when the content did not change', async () => {
    const saved = await service.upsertStatement(dto);
    repo.findOneBy.mockResolvedValue(saved);
    repo.save.mockClear();

    expect(await service.upsertStatement(dto)).toBe(saved);
    expect(repo.save).not.toHaveBeenCalled();
  });
});
