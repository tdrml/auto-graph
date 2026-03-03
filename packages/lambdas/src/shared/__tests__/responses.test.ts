import { describe, it, expect } from 'vitest';
import { success, badRequest, serverError } from '../responses.js';

describe('success', () => {
  it('returns 200 status code', () => {
    const res = success({ id: '1' });
    expect(res.statusCode).toBe(200);
  });

  it('sets Content-Type to application/json', () => {
    const res = success({});
    expect(res.headers?.['Content-Type']).toBe('application/json');
  });

  it('serializes body as JSON', () => {
    const body = { message: 'created', id: 'proj-1' };
    const res = success(body);
    expect(JSON.parse(res.body)).toEqual(body);
  });
});

describe('badRequest', () => {
  it('returns 400 status code', () => {
    const res = badRequest('invalid input');
    expect(res.statusCode).toBe(400);
  });

  it('sets Content-Type to application/json', () => {
    const res = badRequest('msg');
    expect(res.headers?.['Content-Type']).toBe('application/json');
  });

  it('includes error message in body', () => {
    const res = badRequest('missing field');
    expect(JSON.parse(res.body)).toEqual({ error: 'missing field' });
  });
});

describe('serverError', () => {
  it('returns 500 status code', () => {
    const res = serverError('internal error');
    expect(res.statusCode).toBe(500);
  });

  it('sets Content-Type to application/json', () => {
    const res = serverError('msg');
    expect(res.headers?.['Content-Type']).toBe('application/json');
  });

  it('includes error message in body', () => {
    const res = serverError('unexpected failure');
    expect(JSON.parse(res.body)).toEqual({ error: 'unexpected failure' });
  });
});
