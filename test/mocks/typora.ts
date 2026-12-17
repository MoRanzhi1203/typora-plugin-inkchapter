/** In-memory buffer for main entrypoint tests. Disk saves are always supplied by the test. */
export const buffer = { filePath: '', text: '', writes: 0 }
export const editor = { getMarkdown: () => buffer.text }
export const File = {
  bundle: buffer,
  reloadContent(next: string) { buffer.text = next; buffer.writes++ },
}
