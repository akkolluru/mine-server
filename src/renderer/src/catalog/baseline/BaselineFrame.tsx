import { useMemo, useState } from 'react';
import type { ReactElement, SyntheticEvent } from 'react';
import { BASELINE_CSS_TEXT } from './baseline-css';

const DEFAULT_MIN_HEIGHT = 240;

const FRAME_OVERRIDE_CSS =
  'html, body { margin: 0; padding: 0; min-height: auto; background: transparent; } ' +
  'body { padding: 16px; } ' +
  '.wp-catalog-modal-stage .wp-modal-backdrop { position: relative !important; inset: auto !important; min-height: 360px; border-radius: 12px; }';

export interface BaselineFrameProps {
  readonly html: string;
  readonly title?: string | undefined;
  readonly minHeight?: number | undefined;
  readonly className?: string | undefined;
}

function resolveMinHeight(minHeight: number | undefined): number {
  if (typeof minHeight !== 'number' || !Number.isFinite(minHeight)) {
    return DEFAULT_MIN_HEIGHT;
  }
  return Math.max(0, minHeight);
}

function buildBaselineSrcDoc(html: string): string {
  return (
    '<!doctype html><html lang="en"><head><meta charset="UTF-8" />' +
    `<style>${BASELINE_CSS_TEXT}</style>` +
    `<style>${FRAME_OVERRIDE_CSS}</style>` +
    `</head><body>${html}</body></html>`
  );
}

export function BaselineFrame({
  html,
  title,
  minHeight,
  className,
}: BaselineFrameProps): ReactElement {
  const resolvedMinHeight = resolveMinHeight(minHeight);
  const [height, setHeight] = useState<number>(resolvedMinHeight);

  const srcDoc = useMemo(() => buildBaselineSrcDoc(html), [html]);

  const handleLoad = (event: SyntheticEvent<HTMLIFrameElement>): void => {
    const measured = event.currentTarget.contentDocument?.documentElement?.scrollHeight;
    if (typeof measured !== 'number' || !Number.isFinite(measured)) {
      return;
    }
    setHeight(Math.max(measured, resolvedMinHeight));
  };

  const frameHeight = Math.max(height, resolvedMinHeight);

  return (
    <iframe
      title={title ?? 'Baseline preview'}
      srcDoc={srcDoc}
      sandbox="allow-same-origin"
      onLoad={handleLoad}
      className={className}
      style={{
        width: '100%',
        height: `${frameHeight}px`,
        border: 'none',
        display: 'block',
        background: 'transparent',
      }}
    />
  );
}
