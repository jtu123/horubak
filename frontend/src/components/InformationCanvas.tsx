import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { InformationAnalysis } from '../information-layout';
import { drawInformationFrame } from '../information-layout';

export function InformationCanvas({ video, analysis, layout, subtitles, time }: {
  video: RefObject<HTMLVideoElement | null>; analysis: InformationAnalysis; layout: 'material' | 'split'; subtitles: boolean; time: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let handle = 0;
    const draw = () => {
      const node = video.current, context = canvas.current?.getContext('2d');
      if (node && context) drawInformationFrame(context, node, analysis, layout, subtitles, node.readyState ? node.currentTime : time);
      handle = requestAnimationFrame(draw);
    };
    handle = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(handle);
  }, [video, analysis, layout, subtitles, time]);
  return <canvas ref={canvas} width={1080} height={1920} className="information-canvas" aria-label="자료 보존 배치 미리보기" />;
}
