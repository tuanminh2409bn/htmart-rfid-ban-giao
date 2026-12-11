import type { AccountRole, MeResponse } from './types';

export function roleAtWarehouse(user: MeResponse, warehouseId: string): AccountRole {
  const roles = user.warehouseRoles;
  if (!roles) return user.role;
  return Object.hasOwn(roles, warehouseId) ? roles[warehouseId] ?? 'viewer' : 'viewer';
}
