import { describe, expect, it, vi } from 'vitest';
import { observePresentedFrames } from './presented-video-frames';
describe('presented video frames', () => {
  it('uses presented mediaTime and cancels the scheduled callback on disposal', () => {
    let callback!: VideoFrameRequestCallback;
    const node = { requestVideoFrameCallback: vi.fn(fn => { callback = fn; return 7; }), cancelVideoFrameCallback: vi.fn(), currentTime: 99 };
    const frames = vi.fn();
    const dispose = observePresentedFrames(node as unknown as HTMLVideoElement, frames)!;
    callback(10, { mediaTime: 29.9333 } as VideoFrameCallbackMetadata);
    expect(frames).toHaveBeenCalledWith(29.9333);
    expect(node.requestVideoFrameCallback).toHaveBeenCalledTimes(2);
    dispose(); expect(node.cancelVideoFrameCallback).toHaveBeenCalledWith(7);
    callback(11, { mediaTime: 30 } as VideoFrameCallbackMetadata);
    expect(frames).toHaveBeenCalledTimes(1);
  });
  it('declares unavailable frame timing instead of approximating from the playback clock', () => {
    expect(observePresentedFrames({} as HTMLVideoElement, vi.fn())).toBeNull();
  });
});
