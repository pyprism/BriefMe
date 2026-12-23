/** Safe `.md` file name from a page title. Letters of any script are kept. */
export function markdownFileName(title: string): string {
  const name = title
    .replace(/[^\p{L}\p{M}\p{N}_\- ]+/gu, '')
    .trim()
    .slice(0, 60);
  return `${name || 'summary'}.md`;
}
