import { describe, expect, it } from 'vitest';
import { CHECK_EVERY_MS, checkDue, compareVersions, parseVersion, secondsLeft, versionOfRelease, versionToOffer } from './updates.ts';

const release = (tag_name: string, extra: object = {}) => ({ tag_name, draft: false, prerelease: false, html_url: 'https://example.com/elsewhere', ...extra });

describe('versions', () => {
  it('reads x.y.z with or without a v, and nothing else', () => {
    expect(parseVersion('v0.1.0')).toEqual([0, 1, 0]);
    expect(parseVersion('12.0.3')).toEqual([12, 0, 3]);
    for (const text of ['0.1', '0.1.0-beta.1', 'models-voice-embeddings-1', 'v1.2.3.4', ' 1.2.3', '']) expect(parseVersion(text)).toBeNull();
  });

  it('compares each part as a number', () => {
    expect(compareVersions('0.1.1', '0.1.0')).toBeGreaterThan(0);
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '0.99.99')).toBeGreaterThan(0);
    expect(compareVersions('v0.2.0', '0.2.0')).toBe(0);
    expect(compareVersions('0.1.0', '0.1.2')).toBeLessThan(0);
    expect(() => compareVersions('0.1.0', 'latest')).toThrow();
  });
});

describe('releases', () => {
  it('takes a published release, with its page built from the tag', () => {
    expect(versionOfRelease(release('v0.1.1'))).toEqual({ version: '0.1.1', url: 'https://github.com/dzonyv/rezzo/releases/tag/v0.1.1' });
  });

  it('skips drafts, prereleases and tags that are not versions', () => {
    expect(versionOfRelease(release('v0.2.0', { draft: true }))).toBeNull();
    expect(versionOfRelease(release('v0.2.0', { prerelease: true }))).toBeNull();
    expect(versionOfRelease(release('models-voice-embeddings-1', { prerelease: true }))).toBeNull();
    expect(versionOfRelease(release('models-voice-embeddings-1'))).toBeNull();
    expect(versionOfRelease(release('v0.2.0-rc.1'))).toBeNull();
  });

  it('refuses an answer that is not a release', () => {
    expect(() => versionOfRelease({ message: 'API rate limit exceeded' })).toThrow();
    expect(() => versionOfRelease(null)).toThrow();
  });

  it('offers only a newer version that was not dismissed', () => {
    const latest = { version: '0.1.1', url: 'https://github.com/dzonyv/rezzo/releases/tag/v0.1.1' };
    expect(versionToOffer(latest, '0.1.0', null)).toBe(latest);
    expect(versionToOffer(latest, '0.1.1', null)).toBeNull();
    expect(versionToOffer(latest, '0.2.0', null)).toBeNull();
    expect(versionToOffer(latest, '0.1.0', '0.1.1')).toBeNull();
    // Dismissing one version doesn't hide the next.
    expect(versionToOffer(latest, '0.1.0', '0.1.0')).toBe(latest);
    expect(versionToOffer(null, '0.1.0', null)).toBeNull();
    // A test build's version, or a damaged one, offers nothing rather than failing.
    expect(versionToOffer(latest, '0.2.0-beta.1', null)).toBeNull();
    expect(versionToOffer({ ...latest, version: 'latest' }, '0.1.0', null)).toBeNull();
  });
});

describe('when to ask', () => {
  const now = Date.parse('2026-11-30T12:00:00Z');
  it('asks the first time and once a day after', () => {
    expect(checkDue(null, now)).toBe(true);
    expect(checkDue(new Date(now - CHECK_EVERY_MS + 60_000).toISOString(), now)).toBe(false);
    expect(checkDue(new Date(now - CHECK_EVERY_MS).toISOString(), now)).toBe(true);
  });

  it('asks again when the clock went back or the date is damaged', () => {
    expect(checkDue(new Date(now + 3_600_000).toISOString(), now)).toBe(true);
    expect(checkDue('yesterday', now)).toBe(true);
  });
});

describe('download time left', () => {
  const downloading = { phase: 'downloading', version: '0.2.0', transferred: 2_000_000, total: 10_000_000, bytesPerSecond: 400_000 } as const;
  it('is what remains at the current speed', () => {
    expect(secondsLeft(downloading)).toBe(20);
  });
  it('is unknown before the size or the speed is', () => {
    expect(secondsLeft({ ...downloading, total: 0 })).toBeNull();
    expect(secondsLeft({ ...downloading, bytesPerSecond: 0 })).toBeNull();
  });
});
