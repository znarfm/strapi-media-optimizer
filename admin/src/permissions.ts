import { PLUGIN_ID } from './pluginId';

export type AdminPermissionRule = { action: string; subject: null };

export const SETTINGS_PERMISSIONS: AdminPermissionRule[] = [
  { action: `plugin::${PLUGIN_ID}.settings.read`, subject: null },
];

export const CONVERSION_PERMISSIONS: AdminPermissionRule[] = [
  { action: `plugin::${PLUGIN_ID}.conversion.list`, subject: null },
  { action: `plugin::${PLUGIN_ID}.conversion.convert`, subject: null },
];

export const MIGRATION_PERMISSIONS: AdminPermissionRule[] = [
  { action: `plugin::${PLUGIN_ID}.migration.preview`, subject: null },
  { action: `plugin::${PLUGIN_ID}.migration.replace-urls`, subject: null },
  { action: `plugin::${PLUGIN_ID}.migration.batch-copy`, subject: null },
  { action: `plugin::${PLUGIN_ID}.migration.batch-delete`, subject: null },
  { action: `plugin::${PLUGIN_ID}.migration.local-to-cloud`, subject: null },
];

export const ALL_PLUGIN_PERMISSIONS: AdminPermissionRule[] = [
  ...SETTINGS_PERMISSIONS,
  ...CONVERSION_PERMISSIONS,
  ...MIGRATION_PERMISSIONS,
];

export function hasAnyPermission(
  userPermissions: ReadonlyArray<{ action: string }>,
  required: ReadonlyArray<AdminPermissionRule>
): boolean {
  const actions = new Set(userPermissions.map((p) => p.action));
  return required.some((r) => actions.has(r.action));
}
