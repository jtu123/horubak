import { describe, expect, it } from 'vitest';
import { createNaturalEditRequests, parseNaturalEditCommand, validateNaturalEditCommand } from './natural-edit-command';
import { manualEdit } from './workspace-model';

const edit = manualEdit(120);

describe('conservative natural edit fallback', () => {
  it.each(['자막을 위로 옮기지 마', '자막 위로 옮기지마', '화면을 세로로 바꾸지 마', '자막을 크게 하지 말아줘', '자막을 안 옮겨줘', '자막을 위로 안옮겨줘', '화면을 세로로 바꾸면 안돼', '자막을 위로 옮기지는 마', '화면을 세로로 바꾸지는 마'])('does not turn a negative request into an edit: %s', input => {
    expect(parseNaturalEditCommand(input, edit)).toHaveProperty('ambiguous', true);
  });

  it.each(['자막을 위로 옮기고 크게', '자막을 위로 옮겨줘 그리고 화면은 세로로', '자막을 위나 아래로', '자막은 크게, 화면은 가로로', '자막을 위로 옮긴 후 색을 빨갛게', '자막을 위로 옮긴 뒤 색을 빨갛게', '자막을 위로 옮겨서 색을 빨갛게'])('does not silently apply part of a compound request: %s', input => {
    expect(parseNaturalEditCommand(input, edit)).toHaveProperty('ambiguous', true);
  });

  it.each([
    ['자막을 위로 옮겨줘', { subtitlePosition: 'top' }],
    ['자막을 중앙으로 옮겨줘', { subtitlePosition: 'center' }],
    ['자막을 아래로 옮겨줘', { subtitlePosition: 'bottom' }],
    ['자막을 크게 해줘', { subtitleSize: edit.subtitleSize + 4 }],
    ['자막을 작게 해줘', { subtitleSize: edit.subtitleSize - 4 }],
    ['화면을 세로로 바꿔줘', { aspectRatio: '9:16' }],
    ['영상을 가로로 바꿔줘', { aspectRatio: '16:9' }],
    ['화면 비율을 1:1로', { aspectRatio: '1:1' }],
    ['화면 비율을 4:5로', { aspectRatio: '4:5' }],
    ['자막 상단', { subtitlePosition: 'top' }],
    ['자막의 위치를 상단에 배치해주세요.', { subtitlePosition: 'top' }],
    ['자막위로옮겨주세요', { subtitlePosition: 'top' }],
    ['자막 크기를 키워줘', { subtitleSize: edit.subtitleSize + 4 }],
    ['자막을 확대해 주세요', { subtitleSize: edit.subtitleSize + 4 }],
    ['자막을 줄여줘', { subtitleSize: edit.subtitleSize - 4 }],
    ['세로 숏폼으로 바꿔줘', { aspectRatio: '9:16' }],
    ['화면 비율을 정사각형으로 변경해주세요', { aspectRatio: '1:1' }],
    ['영상을 와이드로 바꿔줘', { aspectRatio: '16:9' }],
    ['화면을 피드로 바꿔줘', { aspectRatio: '4:5' }],
  ])('preserves the supported single request: %s', (input, patch) => {
    expect(parseNaturalEditCommand(input as string, edit)).toMatchObject({ patch });
  });

  it.each(['자막을 위로 옮겨줘 색은 빨강', '자막을 크게 만든 다음 잘라줘', '화면을 세로로 바꾼 상태인지 알려줘', '자막을 위로 옮기면 어떨까'])('requires a whole supported command rather than a keyword inside another request: %s', input => {
    expect(parseNaturalEditCommand(input, edit)).toHaveProperty('ambiguous', true);
  });
});

const command = { target: 'subtitle', property: 'position', value: 'top', summary: '자막 위치를 바꿨어요.', needsConfirmation: false };
describe('untrusted natural edit command', () => {
  it.each([
    [command, { subtitlePosition: 'top' }],
    [{ ...command, property: 'size', value: 'increase' }, { subtitleSize: edit.subtitleSize + 4 }],
    [{ ...command, target: 'canvas', property: 'aspectRatio', value: '1:1' }, { aspectRatio: '1:1' }],
    [{ ...command, target: 'video', property: 'aspectRatio', value: '4:5' }, { aspectRatio: '4:5' }],
    [{ ...command, target: 'clip', property: 'range', value: 'custom', startSeconds: 12, endSeconds: 42 }, { start: 12, end: 42, contextApplied: false }],
  ])('applies a supported cross-field combination', (input, patch) => {
    expect(validateNaturalEditCommand(input, edit, 120)).toMatchObject({ patch });
  });
  it.each([
    null, [], {}, { ...command, needsConfirmation: 'false' }, { ...command, summary: '' },
    { ...command, value: ['top'] }, { ...command, target: ['canvas'], property: 'aspectRatio', value: '9:16' },
    { ...command, target: 'clip', property: 'aspectRatio', value: '9:16' },
    { ...command, target: 'subtitle', property: 'aspectRatio', value: '9:16' },
    { ...command, target: 'canvas', property: 'position' },
    { ...command, property: 'size', value: 'huge' },
    { ...command, startSeconds: 1, endSeconds: 31 },
    ...[
      [NaN, 42], [12, Infinity], ['12', 42], [-1, 29], [12, 41], [12, 73], [100, 130],
    ].map(([startSeconds, endSeconds]) => ({ ...command, target: 'clip', property: 'range', value: 'custom', startSeconds, endSeconds })),
    { ...command, target: 'clip', property: 'range', value: 'top', startSeconds: 12, endSeconds: 42 },
  ])('does not expose a patch for malformed or unsupported input: %j', input => {
    expect(validateNaturalEditCommand(input, edit, 120)).not.toHaveProperty('patch');
  });
  it('does not apply even a supported command when clarification is required', () => {
    expect(validateNaturalEditCommand({ ...command, needsConfirmation: true, clarification: '상단이 맞나요?' }, edit, 120)).toEqual({ ambiguous: true, message: '상단이 맞나요?' });
  });
  it('clamps supported subtitle size edits and rejects a nonfinite current size', () => {
    expect(validateNaturalEditCommand({ ...command, property: 'size', value: 'increase' }, { ...edit, subtitleSize: 48 }, 120)).toMatchObject({ patch: { subtitleSize: 48 } });
    expect(validateNaturalEditCommand({ ...command, property: 'size', value: 'increase' }, { ...edit, subtitleSize: NaN }, 120)).not.toHaveProperty('patch');
  });
});

describe('natural edit request lifetime', () => {
  it('aborts a replaced request and never revives it when a later request finishes', () => {
    const requests = createNaturalEditRequests();
    const oldRequest = requests.begin();
    const latestRequest = requests.begin();
    expect(oldRequest.signal.aborted).toBe(true);
    expect(oldRequest.isCurrent()).toBe(false);
    expect(latestRequest.isCurrent()).toBe(true);
    requests.invalidate();
    expect(latestRequest.isCurrent()).toBe(false);
    expect(oldRequest.isCurrent()).toBe(false);
  });
  it('invalidates an in-flight request for an edit-and-undo ABA even if values return to their original state', () => {
    const requests = createNaturalEditRequests();
    const request = requests.begin();
    requests.invalidate(); // manual edit
    requests.invalidate(); // undo returns values to the request snapshot
    expect(request.isCurrent()).toBe(false);
    expect(request.signal.aborted).toBe(true);
  });
});

describe('local fallback clip range', () => {
  it.each([
    ['1초부터 35초까지로 해줘', 1, 35],
    ['10초부터 40초까지', 10, 40],
    ['구간을 5초에서 45초까지 잘라줘', 5, 45],
    ['시작구간을1초,끝구간을 35초로해줘', 1, 35],
    ['시작을 2.5초로 하고 끝을 40초로 바꿔주세요', 2.5, 40],
  ])('reads a whole range request: %s', (input, start, end) => {
    expect(parseNaturalEditCommand(input as string, edit, 120)).toMatchObject({ patch: { start, end, contextApplied: false } });
  });

  it('rejects ranges outside the 30~60 second rule or the source', () => {
    expect(parseNaturalEditCommand('1초부터 10초까지', edit, 120)).toHaveProperty('error');
    expect(parseNaturalEditCommand('100초부터 130초까지', edit, 120)).toHaveProperty('error');
    expect(parseNaturalEditCommand('1초부터 35초까지', edit)).toHaveProperty('error');
  });

  it.each(['시작을 5초로', '1초부터 35초까지 자르고 자막은 위로', '1초부터 35초까지 자르지 마'])('keeps partial or compound range requests unapplied: %s', input => {
    expect(parseNaturalEditCommand(input, edit, 120)).toHaveProperty('ambiguous', true);
  });
});
