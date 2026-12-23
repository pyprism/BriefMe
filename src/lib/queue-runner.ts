import { toErrorInfo } from './errors';
import type { Article } from './extract/types';
import { claimNext, failJob, recoverJobs, removeJob, retryJob } from './storage/queue';

export interface QueueRunnerDeps {
  /** Summarize one article and store the result. */
  run: (article: Article, signal: AbortSignal) => Promise<void>;
  /** Jobs allowed to run at once. */
  limit: () => Promise<number>;
  /** Keep the background alive while a job runs; returns the release function. */
  hold: () => () => void;
}

/**
 * Works through the stored queue. Only as many jobs as the limit are started, so a summary the
 * user asks for directly waits behind those and not behind the whole queue.
 */
export function createQueueRunner(deps: QueueRunnerDeps) {
  const active = new Map<string, AbortController>();
  let recovered: Promise<void> | undefined;
  let pumping: Promise<void> = Promise.resolve();

  async function fill(): Promise<void> {
    // Once per background lifetime, before anything is claimed.
    recovered ??= recoverJobs().catch((error: unknown) => {
      recovered = undefined;
      throw error;
    });
    await recovered;
    while (active.size < (await deps.limit())) {
      const next = await claimNext();
      if (!next) return;
      const controller = new AbortController();
      active.set(next.job.id, controller);
      void execute(next.job.id, next.article, controller);
    }
  }

  async function execute(id: string, article: Article, controller: AbortController) {
    const release = deps.hold();
    try {
      await deps.run(article, controller.signal);
      await removeJob(id);
    } catch (error) {
      if (!controller.signal.aborted) await failJob(id, toErrorInfo(error));
    } finally {
      active.delete(id);
      release();
      void pump();
    }
  }

  function pump(): Promise<void> {
    pumping = pumping.then(fill).catch(() => {});
    return pumping;
  }

  return {
    pump,
    async cancel(id: string): Promise<void> {
      active.get(id)?.abort();
      await removeJob(id);
      // It may have been claimed, but not yet started, while being removed.
      active.get(id)?.abort();
      await pump();
    },
    async retry(id: string): Promise<void> {
      await retryJob(id);
      await pump();
    },
  };
}
