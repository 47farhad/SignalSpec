import { describe, expect, it } from 'vitest';
import { hostedAIErrorResponse, HostedAIError } from '../hostedAI';
import { proRequiredResponse, sanitizeResumePath } from '../plan';
import { safeResume } from '@/components/billing/resume';

describe('sanitizeResumePath', () => {
  it.each([
    ['/projects/a?x=1', '/projects/a?x=1'],
    ['//evil.com', '/projects'],
    ['https://evil.com', '/projects'],
    ['/a\\b', '/projects'],
    ['/a\nb', '/projects'],
    ['/a\rb', '/projects'],
    ['/\t/evil.com', '/projects'],
    [undefined, '/projects'],
    [42, '/projects'],
  ])('%j -> %s', (raw, out) => expect(sanitizeResumePath(raw)).toBe(out));

  it('client safeResume also rejects control characters', () => {
    expect(safeResume('/\t/evil.com')).toBe('/projects');
    expect(safeResume('/projects/a?resume=solve')).toBe('/projects/a?resume=solve');
  });
});

describe('proRequiredResponse', () => {
  it('returns 402 PRO_REQUIRED with feature message', async () => {
    const res = proRequiredResponse('private_repos');
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({
      error: 'Private repositories are a Pro feature.',
      code: 'PRO_REQUIRED',
      feature: 'private_repos',
    });
  });
});

describe('hostedAIErrorResponse', () => {
  it('uses the error status and code', async () => {
    const res = hostedAIErrorResponse(new HostedAIError(429, 'HOSTED_AI_DAILY_LIMIT', 'free', 'busy'));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'busy', code: 'HOSTED_AI_DAILY_LIMIT', plan: 'free' });
  });
});
