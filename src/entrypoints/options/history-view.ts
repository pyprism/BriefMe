import { t } from '../../lib/i18n';
import { markdownFileName } from '../../lib/filename';
import { renderMarkdown } from '../../lib/markdown';
import { h } from '../../lib/ui/dom';
import {
  clearHistory,
  deleteHistory,
  historyToMarkdown,
  listHistory,
  loadStats,
  type HistoryEntry,
} from '../../lib/storage/history';
import { listQueue, QUEUE_KEY, type QueueJob } from '../../lib/storage/queue';
import type { RuntimeMessage } from '../../lib/messaging/types';
import { browser } from 'wxt/browser';

function download(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

const send = (msg: RuntimeMessage) => void browser.runtime.sendMessage(msg).catch(() => {});

const link = (url: string, text: string) =>
  h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text });

function queueItem(job: QueueJob): HTMLElement {
  const state =
    job.status === 'failed'
      ? `${t('queueFailed')}: ${t(`err_${job.error?.kind ?? 'server'}`, job.error?.message)}`
      : t(job.status === 'running' ? 'queueRunning' : 'queuePending');
  return h(
    'div',
    { class: 'item' },
    h('div', { class: 't' }, link(job.url, job.title || job.url)),
    h('div', { class: 'm url', text: job.url }),
    h('div', { class: 'm', text: `${new Date(job.addedAt).toLocaleString()} | ${state}` }),
    h(
      'div',
      { class: 'row' },
      job.status === 'failed' &&
        h('button', {
          class: 'btn',
          text: t('btnRetry'),
          onclick: () => send({ type: 'briefme:queue-retry', id: job.id }),
        }),
      h('button', {
        class: 'btn danger',
        text: t(job.status === 'failed' ? 'btnDelete' : 'btnCancel'),
        onclick: () => send({ type: 'briefme:queue-cancel', id: job.id }),
      }),
    ),
  );
}

export async function renderHistory(container: HTMLElement): Promise<void> {
  let stats = await loadStats();
  let jobs = await listQueue();
  const expanded = new Set<string>();
  let entries = await listHistory();
  let query = '';

  const search = h('input', {
    type: 'text',
    placeholder: t('historySearch'),
    'aria-label': t('historySearch'),
    oninput: () => {
      query = search.value.toLowerCase();
      drawList();
    },
  });
  const list = h('div');

  const item = (e: HistoryEntry) => {
    const body = h('div', { class: 'body', hidden: !expanded.has(e.id) });
    if (!body.hidden) body.innerHTML = renderMarkdown(e.summary);
    return h(
      'div',
      { class: 'item' },
      h('div', { class: 't' }, link(e.url, e.title || e.url)),
      h('div', { class: 'm url', text: e.url }),
      h('div', {
        class: 'm',
        text: `${new Date(e.createdAt).toLocaleString()} | ${e.model} | ${e.style.replace('custom:', '')}`,
      }),
      h(
        'div',
        { class: 'row' },
        h('button', {
          class: 'btn',
          text: t('btnShow'),
          onclick: () => {
            body.hidden = !body.hidden;
            if (body.hidden) expanded.delete(e.id);
            else {
              expanded.add(e.id);
              body.innerHTML = renderMarkdown(e.summary);
            }
          },
        }),
        h('button', {
          class: 'btn',
          text: t('btnCopy'),
          onclick: () => void navigator.clipboard.writeText(historyToMarkdown(e)),
        }),
        h('button', {
          class: 'btn',
          text: t('btnDownload'),
          onclick: () => download(markdownFileName(e.title), historyToMarkdown(e), 'text/markdown'),
        }),
        h('button', {
          class: 'btn danger',
          text: t('btnDelete'),
          onclick: async () => {
            await deleteHistory(e.id);
            entries = entries.filter((x) => x.id !== e.id);
            drawList();
          },
        }),
      ),
      body,
    );
  };

  function drawList(): void {
    const shown = entries.filter(
      (e) => !query || `${e.title} ${e.url} ${e.summary}`.toLowerCase().includes(query),
    );
    list.replaceChildren(
      ...(shown.length ? shown.map(item) : [h('p', { text: t('historyEmpty') })]),
    );
  }

  const queueCard = h('section', { class: 'card' });
  function drawQueue(): void {
    queueCard.hidden = !jobs.length;
    queueCard.replaceChildren(h('h2', { text: t('queueTitle') }), ...jobs.map(queueItem));
  }

  const count = h('b');
  const saved = h('b');
  function drawStats(): void {
    count.textContent = String(stats.summaries);
    saved.textContent = String(Math.round(stats.secondsSaved / 60));
  }

  container.replaceChildren(
    queueCard,
    h(
      'section',
      { class: 'card' },
      h('h2', { text: t('tabHistory') }),
      h(
        'div',
        { class: 'stats' },
        h('div', {}, count, t('statSummaries')),
        h('div', {}, saved, t('statMinutesSaved')),
      ),
      h('div', { class: 'field' }, h('label', { text: t('historySearch') }), search),
      h(
        'div',
        { class: 'row' },
        h('button', {
          class: 'btn',
          text: t('btnExportAll'),
          onclick: () =>
            download('briefme-history.json', JSON.stringify(entries, null, 2), 'application/json'),
        }),
        h('button', {
          class: 'btn danger',
          text: t('btnClearHistory'),
          onclick: async () => {
            if (!confirm(t('confirmClearHistory'))) return;
            await clearHistory();
            entries = [];
            drawList();
          },
        }),
      ),
      list,
    ),
  );
  drawStats();
  drawQueue();
  drawList();

  const onChanged = async (changes: Record<string, unknown>, area: string) => {
    // The tab was switched: this view is gone.
    if (!queueCard.isConnected) return browser.storage.onChanged.removeListener(onChanged);
    if (area !== 'local') return;
    if (changes[QUEUE_KEY]) {
      jobs = await listQueue();
      drawQueue();
    }
    if (changes.history || changes.stats) {
      [entries, stats] = await Promise.all([listHistory(), loadStats()]);
      drawStats();
      drawList();
    }
  };
  browser.storage.onChanged.addListener(onChanged);
  send({ type: 'briefme:queue-wake' });
}
