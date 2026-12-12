import type { Genre } from './types';

/**
 * 영상 종류별 "제작 목적" 예시 문장.
 *
 * 영상 종류(genre)는 AI에 보내지 않는다. AI가 받는 것은 목적 문장 하나이고,
 * 영상 종류는 "어떤 목적 문장을 먼저 제안할지"만 정한다.
 * 한 단어 목적("하이라이트")보다 무엇을 고르고 어디서 자를지 적은 문장이 추천을 더 정확하게 만든다.
 */
export const CONTENT_TYPES: Array<{ value: Genre; label: string }> = [
  { value: 'general', label: '일반' },
  { value: 'lecture', label: '강의' },
  { value: 'speech', label: '연설' },
  { value: 'podcast', label: '팟캐스트' },
];

export const contentTypeLabel = (genre: Genre | undefined) => CONTENT_TYPES.find(type => type.value === genre)?.label ?? '일반';

export interface PurposeExample { genre: Genre; label: string; text: string }

/** 순서: [하이라이트, 핵심 요약, SNS 콘텐츠] — 새 프로젝트의 제작 방식과 같은 순서다. */
const EXAMPLES: Record<Genre, Array<{ label: string; text: string }>> = {
  lecture: [
    { label: '핵심 개념 설명', text: '핵심 개념을 정의하고 예시로 설명하는 장면. 설명이 끝나는 곳까지' },
    { label: '개념 순서 요약', text: '강의의 핵심 개념을 순서대로 보여 주는 장면' },
    { label: '기억에 남는 비유', text: '한 문장으로 기억에 남는 설명이나 비유가 나오는 장면' },
  ],
  speech: [
    { label: '주장과 근거', text: '핵심 주장과 그 근거가 함께 나오는 장면' },
    { label: '주요 주장 요약', text: '연설의 주요 주장을 순서대로 보여 주는 장면' },
    { label: '인상적인 한 문장', text: '청중 반응이 크거나 인상적인 한 문장이 나오는 장면' },
  ],
  podcast: [
    { label: '질문과 답변', text: '질문과 그에 대한 답변이 함께 있는 장면. 답변이 끝나는 곳까지' },
    { label: '대화 요약', text: '대화의 주요 질문과 답을 순서대로 보여 주는 장면' },
    { label: '재미있는 대화', text: '의외의 답이나 재미있는 대화가 오가는 장면' },
  ],
  general: [
    { label: '핵심 장면', text: '핵심 내용을 이해할 수 있는 장면. 설명이나 대화가 끝나는 곳까지' },
    { label: '내용 요약', text: '영상의 핵심 내용을 순서대로 보여 주는 장면' },
    { label: '흥미로운 장면', text: '짧게 봐도 흥미로운 장면' },
  ],
};

/** 새 프로젝트의 "제작 방식"이 목적 칸에 남기던 단어. 예전 프로젝트에도 이 단어가 저장되어 있다. */
const RECIPE_WORDS: Record<string, number> = { '하이라이트': 0, '짧은 요약': 1, 'SNS 콘텐츠': 2, '직접 편집': 0 };
/** 예전 추천 패널의 기본 문장. 사용자가 쓴 문장이 아니므로 예시로 바꿔도 된다. */
const LEGACY_DEFAULT = '핵심 내용을 이해할 수 있는 하이라이트';

export const PURPOSE_MIN_LENGTH = 10;

/** 예전 데이터처럼 영상 종류가 없거나 모르는 값이면 '일반'으로 본다. */
const known = (genre: Genre | undefined): Genre => genre && genre in EXAMPLES ? genre : 'general';

const ALL_TEXTS = new Set(Object.values(EXAMPLES).flatMap(items => items.map(item => item.text)));

/** 현재 영상 종류의 예시를 먼저, 나머지 종류의 예시를 그 뒤에 둔다. */
export function purposeExamples(value: Genre | undefined): PurposeExample[] {
  const genre = known(value);
  const order = [genre, ...CONTENT_TYPES.map(type => type.value).filter(value => value !== genre)];
  return order.flatMap(value => EXAMPLES[value].map(item => ({ genre: value, ...item })));
}

/**
 * 저장된 목적을 목적 칸에 보여 줄 문장으로 바꾼다.
 * - 비었거나 제작 방식 단어("하이라이트" 등)이면 영상 종류에 맞는 예시 문장
 * - 사용자가 쓴 문장은 그대로
 */
export function purposeSentence(value: Genre | undefined, purpose?: string) {
  const genre = known(value);
  const text = purpose?.trim() ?? '';
  if (!text || text === LEGACY_DEFAULT) return EXAMPLES[genre][0].text;
  const index = RECIPE_WORDS[text];
  return index === undefined ? text : EXAMPLES[genre][index].text;
}

/** 새 프로젝트에서 저장할 목적. "직접 편집"은 추천을 쓰지 않는 방식이라 단어 그대로 둔다. */
export function recipePurpose(genre: Genre, recipe: string) {
  return recipe === '직접 편집' ? recipe : purposeSentence(genre, recipe);
}

/** 예시 버튼을 눌렀을 때 확인 없이 바꿔도 되는 목적인가(비었거나, 예시·제작 방식 단어 그대로). */
export function replaceablePurpose(purpose: string) {
  const value = purpose.trim();
  return !value || value === LEGACY_DEFAULT || ALL_TEXTS.has(value) || value in RECIPE_WORDS;
}

/** 무엇을, 어디까지 담을지 알기 어려울 만큼 짧은 목적인가. 빈 목적은 별도 오류로 안내한다. */
export function purposeTooShort(purpose: string) {
  const length = purpose.trim().length;
  return length > 0 && length < PURPOSE_MIN_LENGTH;
}
