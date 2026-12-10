import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { ExportProgressDialog } from './ExportProgressDialog';

function render(open: boolean) {
  return renderToStaticMarkup(<MemoryRouter><ExportProgressDialog open={open}
    status={{ state: 'rendering', message: '영상 렌더링·다운로드 중…' }}
    preview={<video src="/authorized-original.mp4" preload="metadata" />}
    onClose={() => {}} onCancel={() => {}} returnFocusRef={{ current: null }} resultPath="/projects/test?tab=clips" /></MemoryRouter>);
}

describe('export progress media lifetime', () => {
  it('does not request preview media while its dialog is closed', () => {
    const html = render(false);
    expect(html).not.toContain('<video');
    expect(html).not.toContain('authorized-original.mp4');
  });

  it('keeps the original preview and cancellation available while processing is visible', () => {
    const html = render(true);
    expect(html).toContain('<video');
    expect(html).toContain('/authorized-original.mp4');
    expect(html).toContain('MP4 출력 취소');
    expect(html).toContain('aria-label="MP4 출력 진행"');
  });
});
