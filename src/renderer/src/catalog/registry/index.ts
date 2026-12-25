import type { CatalogGroup, CatalogItem } from '../catalog-types';
import { consoleCatalogGroup } from './console-section';
import { dashboardCatalogGroup } from './dashboard-section';
import { modalsCatalogGroup } from './modals-section';
import { settingsCatalogGroup } from './settings-section';
import { shellCatalogGroup } from './shell-section';
import { snapshotsCatalogGroup } from './snapshots-section';
import { tokensCatalogGroup } from './tokens-section';

export const CATALOG_GROUPS: readonly CatalogGroup[] = [
  tokensCatalogGroup,
  shellCatalogGroup,
  dashboardCatalogGroup,
  consoleCatalogGroup,
  snapshotsCatalogGroup,
  settingsCatalogGroup,
  modalsCatalogGroup,
];

export const ALL_CATALOG_ITEMS: readonly CatalogItem[] = CATALOG_GROUPS.flatMap(
  (group) => group.items,
);

const CATALOG_ITEM_BY_ID = new Map<string, CatalogItem>(
  ALL_CATALOG_ITEMS.map((item) => [item.id, item]),
);

export function findCatalogItemById(id: string): CatalogItem | undefined {
  return CATALOG_ITEM_BY_ID.get(id);
}
