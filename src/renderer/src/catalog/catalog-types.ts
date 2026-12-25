import type { ReactElement } from 'react';

export type CatalogViewMode = 'live' | 'split' | 'baseline';
export type CatalogViewportWidth = 'full' | '1280' | '960' | '760';
export type CatalogReviewStatus = 'not_started' | 'in_progress' | 'approved';
export type CatalogItemKind = 'tokens' | 'page' | 'section' | 'modal';

export interface CatalogReviewRecord {
  readonly status: CatalogReviewStatus;
  readonly note: string;
  readonly updatedAt: string;
}

export type CatalogReviewMap = Readonly<Record<string, CatalogReviewRecord>>;

export interface CatalogStatePreset {
  readonly id: string;
  readonly label: string;
  readonly description?: string | undefined;
}

export interface CatalogRenderContext {
  readonly presetId: string;
  readonly notify: (message: string) => void;
}

export interface CatalogItem {
  readonly id: string;
  readonly title: string;
  readonly kind: CatalogItemKind;
  readonly description: string;
  readonly sourceFile: string;
  readonly presets?: readonly CatalogStatePreset[] | undefined;
  readonly defaultPresetId?: string | undefined;
  readonly canvasPadding?: 'default' | 'none' | undefined;
  readonly render: (ctx: CatalogRenderContext) => ReactElement;
}

export interface CatalogGroup {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly items: readonly CatalogItem[];
}
