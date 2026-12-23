import { browser } from 'wxt/browser';
import type { ErrorInfo } from '../errors';
import type { Article } from '../extract/types';
import { t } from '../i18n';
import { exclusive, hashKey } from './history';

export interface QueueJob {
  id: string;
  url: string;
  /** Hash of URL and text: two selections from one page are two jobs. */
  key: string;
  title: string;
  addedAt: number;
  status: 'pending' | 'running' | 'failed';
  /** Times the job was started. Counts restarts after the background was stopped mid-job. */
  attempts: number;
  error?: ErrorInfo;
}

export const QUEUE_KEY = 'queue';
export const QUEUE_LIMIT = 50;
export const MAX_ATTEMPTS = 3;

/** Article text is stored per job, so status changes do not rewrite every article. */
const textKey = (id: string) => `queueText:${id}`;

export async function listQueue(): Promise<QueueJob[]> {
  const got = await browser.storage.local.get(QUEUE_KEY);
  return (got[QUEUE_KEY] as QueueJob[] | undefined) ?? [];
}

const save = (jobs: QueueJob[]) => browser.storage.local.set({ [QUEUE_KEY]: jobs });

/** Add a page. The same text queued again replaces its old job, unless that one is running. */
export function enqueue(article: Article): Promise<QueueJob> {
  return exclusive(async () => {
    const jobs = await listQueue();
    const key = await hashKey([article.url, article.text]);
    const same = jobs.filter((j) => j.key === key);
    const running = same.find((j) => j.status === 'running');
    if (running) return running;
    const kept = jobs.filter((j) => !same.includes(j));
    if (kept.length >= QUEUE_LIMIT) throw new Error(t('queueFull'));
    const job: QueueJob = {
      id: crypto.randomUUID(),
      url: article.url,
      key,
      title: article.title,
      addedAt: Date.now(),
      status: 'pending',
      attempts: 0,
    };
    await browser.storage.local.set({ [textKey(job.id)]: article });
    await save([...kept, job]);
    for (const old of same) await browser.storage.local.remove(textKey(old.id));
    return job;
  });
}

/** Mark the oldest waiting job as running and return it with its article. */
export function claimNext(): Promise<{ job: QueueJob; article: Article } | undefined> {
  return exclusive(async () => {
    const jobs = await listQueue();
    for (const job of jobs) {
      if (job.status !== 'pending') continue;
      const got = await browser.storage.local.get(textKey(job.id));
      const article = got[textKey(job.id)] as Article | undefined;
      if (!article) {
        job.status = 'failed';
        job.error = { kind: 'no-content', message: '' };
        continue;
      }
      job.status = 'running';
      job.attempts++;
      await save(jobs);
      return { job, article };
    }
    await save(jobs);
    return undefined;
  });
}

function update(id: string, change: (job: QueueJob) => void): Promise<void> {
  return exclusive(async () => {
    const jobs = await listQueue();
    const job = jobs.find((j) => j.id === id);
    if (!job) return;
    change(job);
    await save(jobs);
  });
}

export const failJob = (id: string, error: ErrorInfo): Promise<void> =>
  update(id, (job) => {
    job.status = 'failed';
    job.error = error;
  });

export const retryJob = (id: string): Promise<void> =>
  update(id, (job) => {
    if (job.status !== 'failed') return;
    job.status = 'pending';
    job.attempts = 0;
    delete job.error;
  });

/** Drop a job and its text: finished or cancelled. */
export function removeJob(id: string): Promise<void> {
  return exclusive(async () => {
    await save((await listQueue()).filter((j) => j.id !== id));
    await browser.storage.local.remove(textKey(id));
  });
}

/** Remove every job and its text. */
export function clearQueue(): Promise<void> {
  return exclusive(async () => {
    const jobs = await listQueue();
    await browser.storage.local.remove([QUEUE_KEY, ...jobs.map((j) => textKey(j.id))]);
  });
}

/**
 * Call when the background starts: jobs still marked running were interrupted. They wait again,
 * unless they were already started too often.
 */
export function recoverJobs(): Promise<void> {
  return exclusive(async () => {
    const jobs = await listQueue();
    const stale = jobs.filter((j) => j.status === 'running');
    if (!stale.length) return;
    for (const job of stale) {
      if (job.attempts < MAX_ATTEMPTS) job.status = 'pending';
      else {
        job.status = 'failed';
        job.error = { kind: 'aborted', message: '' };
      }
    }
    await save(jobs);
  });
}
