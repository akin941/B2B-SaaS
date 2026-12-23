/** A permission is named `module.resource.action`, for example `organization.tree.read`. */
export type PermissionKey = `${string}.${string}.${string}`;

const KEY = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

/** The type above also lets four segments through; this is the check that counts. */
export const isPermissionKey = (value: unknown): value is PermissionKey =>
  typeof value === 'string' && KEY.test(value);
