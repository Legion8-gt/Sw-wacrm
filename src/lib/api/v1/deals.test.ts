import { describe, it, expect } from 'vitest';

import {
  DealInputError,
  parseDealCreate,
  parseDealPatch,
  serializePipeline,
} from './deals';

const P = '11111111-1111-4111-8111-111111111111';
const C = '22222222-2222-4222-8222-222222222222';
const S = '33333333-3333-4333-8333-333333333333';

describe('parseDealPatch', () => {
  it('accepts the editable fields', () => {
    expect(
      parseDealPatch({
        stage_id: S,
        status: 'won',
        value: '1500000.555',
        currency: 'idr',
        notes: '',
        expected_close_date: '2027-01-31',
      })
    ).toEqual({
      stage_id: S,
      status: 'won',
      value: 1500000.56,
      currency: 'IDR',
      notes: null,
      expected_close_date: '2027-01-31',
    });
  });

  it.each([
    [{ status: 'active' }, 'status'],
    [{ stage_id: 'nope' }, 'stage_id'],
    [{ stage_id: null }, 'stage_id'],
    [{ value: -1 }, 'value'],
    [{ currency: 'RP' }, 'currency'],
    [{ title: '  ' }, 'title'],
    [{ expected_close_date: '31-01-2027' }, 'expected_close_date'],
  ])('rejects %j', (input, field) => {
    expect(() => parseDealPatch(input)).toThrow(DealInputError);
    expect(() => parseDealPatch(input)).toThrow(field);
  });

  it('rejects non-objects', () => {
    expect(() => parseDealPatch([])).toThrow(DealInputError);
    expect(() => parseDealPatch(null)).toThrow(DealInputError);
  });
});

describe('parseDealCreate', () => {
  it('requires pipeline, contact and title', () => {
    expect(() => parseDealCreate({ contact_id: C, title: 'x' })).toThrow(
      'pipeline_id'
    );
    expect(() => parseDealCreate({ pipeline_id: P, title: 'x' })).toThrow(
      'contact_id'
    );
    expect(() => parseDealCreate({ pipeline_id: P, contact_id: C })).toThrow(
      'title'
    );
  });

  it('returns a clean create payload', () => {
    expect(
      parseDealCreate({
        pipeline_id: P,
        contact_id: C,
        title: ' Paket A ',
        value: 100,
      })
    ).toEqual({
      pipeline_id: P,
      contact_id: C,
      title: 'Paket A',
      value: 100,
    });
  });
});

describe('serializePipeline', () => {
  it('orders stages by position', () => {
    const out = serializePipeline({
      id: P,
      name: 'Sales',
      created_at: 't',
      pipeline_stages: [
        { id: 'b', name: 'Nego', position: 1, color: '#000' },
        { id: 'a', name: 'Baru', position: 0, color: '#000' },
      ],
    });
    expect(out.stages.map((s) => s.name)).toEqual(['Baru', 'Nego']);
  });
});
