import type { EditState, TranscriptWord } from '../types';
import { subtitleWordParts } from '../transcript-words';
import './subtitle-words.css';

/** Keep keyword styling across word boundaries while marking the playback word. */
export function SubtitleText({ edit, words, time }: { edit: EditState; words?: TranscriptWord[]; time: number }) {
  const keywords = edit.subtitleHighlightKeywords.filter(Boolean).sort((a, b) => b.length - a.length);
  const escaped = keywords.map(keyword => keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const parts = keywords.length ? edit.subtitle.split(new RegExp(`(${escaped.join('|')})`, 'gi')) : [edit.subtitle];
  const timed = subtitleWordParts(edit.subtitle, edit.subtitleWordHighlight === true ? words : undefined, time);
  let offset = 0;
  return <>{parts.map((part, index) => {
    const left = offset;
    offset += part.length;
    let wordOffset = 0;
    const content = timed.map((word, wordIndex) => {
      const start = Math.max(left, wordOffset), end = Math.min(offset, wordOffset + word.text.length);
      wordOffset += word.text.length;
      return start < end ? <span key={wordIndex} className={word.active ? 'timed-subtitle-word is-speaking' : undefined}
        data-current-word={word.active ? 'true' : undefined}>{edit.subtitle.slice(start, end)}</span> : null;
    });
    return keywords.some(keyword => part.toLowerCase() === keyword.toLowerCase())
      ? <mark key={index} style={{ color: edit.subtitleHighlightColor, fontWeight: 800, background: 'transparent' }}>{content}</mark>
      : <span key={index}>{content}</span>;
  })}</>;
}
