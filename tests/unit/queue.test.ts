import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Article } from '../../src/lib/extract/types';

const store: Record<string, unknown> = {};

vi.mock('wxt/browser', () => ({
  browser: {
    storage: {
      local: {
        get: async (key: string) => (key in store ? { [key]: structuredClone(store[key]) } : {}),
        set: async (items: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(items)) store[k] = structuredClone(v);
        },
        remove: async (keys: string | string[]) => {
          for (const k of [keys].flat()) delete store[k];
        },
      },
    },
  },
}));

const q = await import('../../src/lib/storage/queue');
const { createQueueRunner } = await import('../../src/lib/queue-runner');

const article = (n: number): Article => ({
  title: `T${n}`,
  url: `https://x.org/${n}`,
  byline: '',
  siteName: '',
  lang: 'en',
  text: `text ${n}`,
  source: 'readability',
});

const texts = () => Object.keys(store).filter((k) => k.startsWith('queueText:'));

beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
});

describe('queue storage', () => {
  it('claims jobs oldest first and removes their text when done', async () => {
    await q.enqueue(article(1));
    await q.enqueue(article(2));
    const first = await q.claimNext();
    expect(first?.article.text).toBe('text 1');
    await q.removeJob(first!.job.id);
    expect((await q.listQueue()).map((j) => j.url)).toEqual(['https://x.org/2']);
    expect(texts()).toHaveLength(1);
  });

  it('replaces a waiting job for the same page but keeps a running one', async () => {
    await q.enqueue(article(1));
    await q.enqueue(article(1));
    expect(await q.listQueue()).toHaveLength(1);
    expect(texts()).toHaveLength(1);
    const running = await q.claimNext();
    expect((await q.enqueue(article(1))).id).toBe(running!.job.id);
    expect(await q.listQueue()).toHaveLength(1);
  });

  it('keeps different text from one page as separate jobs, waiting or running', async () => {
    const other = { ...article(1), text: 'another selection' };
    await q.enqueue(article(1));
    await q.enqueue(other);
    expect(await q.listQueue()).toHaveLength(2);
    await q.claimNext();
    await q.enqueue({ ...article(1), text: 'third' });
    expect(await q.listQueue()).toHaveLength(3);
    expect(texts()).toHaveLength(3);
  });

  it('clears jobs and their text', async () => {
    await q.enqueue(article(1));
    await q.clearQueue();
    expect(await q.listQueue()).toEqual([]);
    expect(texts()).toEqual([]);
  });

  it('refuses to grow past the limit', async () => {
    for (let i = 0; i < q.QUEUE_LIMIT; i++) await q.enqueue(article(i));
    await expect(q.enqueue(article(999))).rejects.toThrow('queueFull');
  });

  it('gives up on a job that keeps being interrupted, and can retry it', async () => {
    await q.enqueue(article(1));
    for (let i = 0; i < q.MAX_ATTEMPTS; i++) {
      expect(await q.claimNext()).toBeDefined();
      await q.recoverJobs();
    }
    const [job] = await q.listQueue();
    expect(job?.status).toBe('failed');
    await q.retryJob(job!.id);
    expect((await q.listQueue())[0]).toMatchObject({ status: 'pending', attempts: 0 });
  });
});

describe('queue runner', () => {
  const setup = () => {
    const started: { url: string; signal: AbortSignal; done: (e?: Error) => void }[] = [];
    const runner = createQueueRunner({
      run: (a, signal) =>
        new Promise<void>((resolve, reject) => {
          started.push({ url: a.url, signal, done: (e) => (e ? reject(e) : resolve()) });
        }),
      limit: async () => 1,
      hold: () => () => {},
    });
    return { runner, started };
  };

  it('runs one job at a time, in order, and keeps failures', async () => {
    const { runner, started } = setup();
    await q.enqueue(article(1));
    await q.enqueue(article(2));
    await runner.pump();
    await runner.pump();
    expect(started.map((s) => s.url)).toEqual(['https://x.org/1']);
    started[0]!.done(new Error('boom'));
    await vi.waitFor(() => expect(started).toHaveLength(2));
    started[1]!.done();
    await vi.waitFor(async () => expect(await q.listQueue()).toHaveLength(1));
    expect((await q.listQueue())[0]).toMatchObject({
      url: 'https://x.org/1',
      status: 'failed',
      error: { message: 'boom' },
    });
  });

  it('aborts a cancelled job and moves on', async () => {
    const { runner, started } = setup();
    const job = await q.enqueue(article(1));
    await q.enqueue(article(2));
    await runner.pump();
    await runner.cancel(job.id);
    expect(started[0]!.signal.aborted).toBe(true);
    started[0]!.done(new DOMException('Aborted', 'AbortError'));
    await vi.waitFor(() => expect(started).toHaveLength(2));
    expect((await q.listQueue()).map((j) => j.url)).toEqual(['https://x.org/2']);
  });

  it('resumes a job left running by a stopped background', async () => {
    await q.enqueue(article(1));
    await q.claimNext();
    const { runner, started } = setup();
    await runner.pump();
    expect(started.map((s) => s.url)).toEqual(['https://x.org/1']);
  });
});
