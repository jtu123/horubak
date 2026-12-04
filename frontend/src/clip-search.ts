import { searchText } from './project-search';
import type { Clip } from './types';

export function searchClips(clips: Clip[], value: string): Clip[] {
  const query = searchText(value);
  return clips.filter(clip => searchText(clip.title).includes(query));
}
