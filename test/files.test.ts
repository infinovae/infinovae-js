import { describe, expect, it } from 'vitest';
import { filenameOf, toFormData } from '../src/index.js';

describe('filenameOf', () => {
  it('reads Content-Disposition', () => {
    expect(filenameOf('attachment; filename="FA2612-0001.pdf"')).toBe('FA2612-0001.pdf');
    expect(filenameOf('attachment; filename=export.csv')).toBe('export.csv');
    expect(filenameOf(`attachment; filename="x.pdf"; filename*=UTF-8''%C3%A9t%C3%A9.pdf`)).toBe('été.pdf');
    expect(filenameOf('attachment; filename="a \\"b\\".pdf"')).toBe('a "b".pdf');
    expect(filenameOf('inline')).toBeUndefined();
    expect(filenameOf(null)).toBeUndefined();
  });
});

describe('toFormData', () => {
  it('puts files as files and the rest as text', async () => {
    const form = toFormData({
      file: new Blob(['abc'], { type: 'text/plain' }),
      description: 'Scan',
      tags: ['a', 'b'],
      meta: { x: 1 },
      count: 2,
      skipped: undefined,
    });
    expect(((form.get('file') as File).name)).toBe('blob');
    expect(form.get('description')).toBe('Scan');
    expect(form.getAll('tags')).toEqual(['a', 'b']);
    expect(form.get('meta')).toBe('{"x":1}');
    expect(form.get('count')).toBe('2');
    expect(form.has('skipped')).toBe(false);
  });
});
