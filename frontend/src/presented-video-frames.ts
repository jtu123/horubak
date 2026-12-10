/** Only presented media time drives automatic framing; timeupdate is deliberately excluded. */
export function observePresentedFrames(video: HTMLVideoElement, onFrame: (mediaTime: number) => void): (() => void) | null {
  if (typeof video.requestVideoFrameCallback !== 'function') return null;
  let active = true;
  let handle = 0;
  const next: VideoFrameRequestCallback = (_now, frame) => {
    if (!active) return;
    onFrame(frame.mediaTime);
    handle = video.requestVideoFrameCallback(next);
  };
  handle = video.requestVideoFrameCallback(next);
  return () => { active = false; video.cancelVideoFrameCallback(handle); };
}
