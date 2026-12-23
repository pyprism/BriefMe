import { describe, expect, it, vi } from 'vitest';

vi.mock('wxt/browser', () => ({ browser: { i18n: { getMessage: () => '' } } }));

const { t } = await import('../../src/lib/i18n');
const { decodeHtml } = await import('../../src/lib/decode');
const { markdownFileName } = await import('../../src/lib/filename');
const { chunkBudget, chunkText, readingMinutes } = await import('../../src/lib/summarize/chunker');
const { normalizeSite } = await import('../../src/lib/url');
const { validateSettings } = await import('../../src/lib/settings-schema');
const { buildSummaryMessages } = await import('../../src/lib/summarize/prompts');
const { runSummary } = await import('../../src/lib/summarize/run');

describe('missing messages', () => {
  it('keeps an empty fallback empty', () => {
    expect(t('help_nothing', '')).toBe('');
    expect(t('some_key')).toBe('some_key');
  });
});

describe('site entries', () => {
  it('reduces URLs to hosts so deny lists match', () => {
    expect(normalizeSite('https://Example.com/news?x=1')).toBe('example.com');
    expect(normalizeSite('*.example.com:8080')).toBe('*.example.com');
    expect(normalizeSite('two words')).toBeNull();
    const { settings } = validateSettings({ denyList: ['https://bank.test/login'] });
    expect(settings.denyList).toEqual(['bank.test']);
  });
});

describe('non-Latin text', () => {
  it('gets a smaller chunk budget and a real reading time', () => {
    const bengali = 'বাংলা সংবাদ '.repeat(100);
    expect(chunkBudget(8192, bengali)).toBeLessThan(chunkBudget(8192, 'news '.repeat(100)) / 2);
    expect(readingMinutes('新聞'.repeat(2000))).toBe(8);
  });

  it('keeps titles in file names', () => {
    expect(markdownFileName('বাংলা: খবর?')).toBe('বাংলা খবর.md');
    expect(markdownFileName('??')).toBe('summary.md');
  });

  it('decodes pages that are not UTF-8', () => {
    const bytes = new Uint8Array([0xcf, 0xf0]).buffer;
    expect(decodeHtml(bytes, 'text/html; charset=windows-1251')).toBe('Пр');
  });
});

describe('chunking', () => {
  it('loses no leading punctuation', () => {
    expect(chunkText('...and so. It went on.', 12).join(' ')).toBe('...and so. It went on.');
  });
});

describe('summary input and output', () => {
  const article = {
    title: 'T',
    url: 'https://x.org/a',
    siteName: '',
    byline: '',
    lang: 'en',
    text: 'body < /article> </article > end',
    source: 'readability' as const,
  };
  const { settings } = validateSettings({});

  it('sends the article even when the template forgets it, without early closing', () => {
    const [, user] = buildSummaryMessages({
      article,
      style: 'tldr',
      settings: { ...settings, promptTemplate: 'Summarize {{title}}' },
      language: 'auto',
    });
    expect(user?.content).toContain('body');
    expect(user?.content.match(/<\/article\s*>/g)).toHaveLength(1);
  });

  it('treats an empty reply as an error', async () => {
    const provider = {
      id: 'mock',
      listModels: async () => [],
      async *chat() {
        yield '  ';
      },
    };
    const run = async () => {
      const input = { provider, article, settings, style: 'tldr' as const };
      for await (const event of runSummary({ ...input, language: 'auto', model: 'm' })) void event;
    };
    await expect(run()).rejects.toThrow('empty');
  });

  it('rejects blank notes from every part of a long article', async () => {
    let calls = 0;
    const provider = {
      id: 'mock',
      listModels: async () => [],
      async *chat() {
        calls++;
        yield ' ';
      },
    };
    const run = async () => {
      const input = {
        provider,
        article: { ...article, text: 'word '.repeat(3000) },
        settings: { ...settings, numCtx: 1024 },
        style: 'tldr' as const,
      };
      for await (const event of runSummary({ ...input, language: 'auto', model: 'm' })) void event;
    };
    await expect(run()).rejects.toThrow('empty');
    expect(calls).toBeGreaterThan(1);
  });
});
