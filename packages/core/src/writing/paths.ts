export function getChapterFilePath(chapterNumber: number): string {
  return `manuscript/chapter-${String(chapterNumber).padStart(2, '0')}.md`;
}
