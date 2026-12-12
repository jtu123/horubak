import { describe, expect, it } from 'vitest';
import { purposeExamples, purposeSentence, purposeTooShort, recipePurpose, replaceablePurpose } from './content-presets';
import type { Genre } from './types';

describe('content presets', () => {
  it('turns recipe words and empty purposes into a sentence for the content type', () => {
    expect(purposeSentence('lecture', '하이라이트')).toBe('핵심 개념을 정의하고 예시로 설명하는 장면. 설명이 끝나는 곳까지');
    expect(purposeSentence('podcast', '짧은 요약')).toBe('대화의 주요 질문과 답을 순서대로 보여 주는 장면');
    expect(purposeSentence('speech', 'SNS 콘텐츠')).toBe('청중 반응이 크거나 인상적인 한 문장이 나오는 장면');
    expect(purposeSentence('general', undefined)).toBe('핵심 내용을 이해할 수 있는 장면. 설명이나 대화가 끝나는 곳까지');
    expect(purposeSentence('lecture', '핵심 내용을 이해할 수 있는 하이라이트')).toContain('핵심 개념을 정의');
  });
  it('keeps a purpose the user wrote', () => {
    expect(purposeSentence('lecture', '  Observer 패턴을 설명하는 부분  ')).toBe('Observer 패턴을 설명하는 부분');
    expect(replaceablePurpose('Observer 패턴을 설명하는 부분')).toBe(false);
    expect(replaceablePurpose('하이라이트')).toBe(true);
    expect(replaceablePurpose('')).toBe(true);
    expect(replaceablePurpose(purposeSentence('podcast'))).toBe(true);
  });
  it('stores a sentence for new projects but leaves manual editing as is', () => {
    expect(recipePurpose('lecture', '하이라이트')).toContain('핵심 개념');
    expect(recipePurpose('lecture', '직접 편집')).toBe('직접 편집');
  });
  it('lists the project type first, then every other type, and treats unknown types as general', () => {
    const examples = purposeExamples('podcast');
    expect(examples).toHaveLength(12);
    expect(examples.slice(0, 3).every(example => example.genre === 'podcast')).toBe(true);
    expect(new Set(examples.map(example => example.genre)).size).toBe(4);
    expect(purposeExamples(undefined)[0].genre).toBe('general');
    expect(purposeSentence('unknown' as Genre)).toBe(purposeSentence('general'));
  });
  it('flags purposes too short to say what to keep and where to cut', () => {
    expect(purposeTooShort('하이라이트')).toBe(true);
    expect(purposeTooShort('')).toBe(false);
    expect(purposeTooShort('질문과 답변이 끝나는 곳까지')).toBe(false);
  });
});
