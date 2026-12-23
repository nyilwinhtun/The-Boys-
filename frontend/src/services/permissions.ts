import type { UserProfileRecord, UserRole } from '../data/local/types'

export type Permission =
  | 'POS_SELL'
  | 'POS_DISCOUNT_STANDARD'
  | 'POS_DISCOUNT_OWNER_OVERRIDE'
  | 'POS_VOID_SALE'
  | 'INVENTORY_MANAGE'
  | 'STOCK_OPENING'
  | 'STOCK_ADJUST'
  | 'PURCHASE_MANAGE'
  | 'SUPPLIER_PAYMENT'
  | 'TRANSFER_REQUEST'
  | 'TRANSFER_APPROVE'
  | 'TRANSFER_DISPATCH'
  | 'TRANSFER_RECEIVE'
  | 'TRADEIN_CREATE'
  | 'TRADEIN_APPROVE'
  | 'RETURN_CREATE'
  | 'RETURN_INSPECT'
  | 'ACCOUNTING_VIEW'
  | 'ACCOUNTING_MANAGE'
  | 'EXPENSE_RECORD'
  | 'CASH_CLOSE'
  | 'REPORTS_VIEW'
  | 'TEAM_MANAGE'
  | 'SETTINGS_MANAGE'
  | 'BACKUP_RESTORE'

const ROLE_PERMISSIONS: Record<UserRole, ReadonlySet<Permission>> = {
  OWNER: new Set<Permission>([
    'POS_SELL',
    'POS_DISCOUNT_STANDARD',
    'POS_DISCOUNT_OWNER_OVERRIDE',
    'POS_VOID_SALE',
    'INVENTORY_MANAGE',
    'STOCK_OPENING',
    'STOCK_ADJUST',
    'PURCHASE_MANAGE',
    'SUPPLIER_PAYMENT',
    'TRANSFER_REQUEST',
    'TRANSFER_APPROVE',
    'TRANSFER_DISPATCH',
    'TRANSFER_RECEIVE',
    'TRADEIN_CREATE',
    'TRADEIN_APPROVE',
    'RETURN_CREATE',
    'RETURN_INSPECT',
    'ACCOUNTING_VIEW',
    'ACCOUNTING_MANAGE',
    'EXPENSE_RECORD',
    'CASH_CLOSE',
    'REPORTS_VIEW',
    'TEAM_MANAGE',
    'SETTINGS_MANAGE',
    'BACKUP_RESTORE',
  ]),
  ACCOUNTANT: new Set<Permission>([
    'ACCOUNTING_VIEW',
    'ACCOUNTING_MANAGE',
    'SUPPLIER_PAYMENT',
    'EXPENSE_RECORD',
    'CASH_CLOSE',
    'REPORTS_VIEW',
    'BACKUP_RESTORE',
  ]),
  BRANCH_MANAGER: new Set<Permission>([
    'POS_SELL',
    'POS_DISCOUNT_STANDARD',
    'POS_VOID_SALE',
    'INVENTORY_MANAGE',
    'STOCK_OPENING',
    'STOCK_ADJUST',
    'PURCHASE_MANAGE',
    'TRANSFER_REQUEST',
    'TRANSFER_DISPATCH',
    'TRANSFER_RECEIVE',
    'TRADEIN_CREATE',
    'RETURN_CREATE',
    'ACCOUNTING_VIEW',
    'EXPENSE_RECORD',
    'CASH_CLOSE',
    'REPORTS_VIEW',
  ]),
  SALES_STAFF: new Set<Permission>([
    'POS_SELL',
    'POS_DISCOUNT_STANDARD',
    'TRADEIN_CREATE',
    'RETURN_CREATE',
  ]),
  STOCK_STAFF: new Set<Permission>([
    'INVENTORY_MANAGE',
    'STOCK_OPENING',
    'STOCK_ADJUST',
    'PURCHASE_MANAGE',
    'TRANSFER_REQUEST',
    'TRANSFER_DISPATCH',
    'TRANSFER_RECEIVE',
  ]),
}

export const DEFAULT_ROLE_DISCOUNT_LIMITS: Record<UserRole, number> = {
  OWNER: 100,
  BRANCH_MANAGER: 15,
  SALES_STAFF: 5,
  ACCOUNTANT: 0,
  STOCK_STAFF: 0,
}

export function hasPermission(
  actor: UserProfileRecord | null | undefined,
  permission: Permission,
  targetBranchId?: string,
): boolean {
  if (!actor || actor.status !== 'ACTIVE') return false

  // Owner has global access across all branches
  if (actor.role === 'OWNER') return true

  // Branch restriction check for non-Owner, non-Accountant roles when targetBranchId is specified
  if (
    targetBranchId
    && actor.role !== 'ACCOUNTANT'
    && actor.branchId
    && actor.branchId !== targetBranchId
  ) {
    // Allow receiving transfers into own branch, or requesting from own branch, handled by caller passing the actor's branch
    return false
  }

  // Special Shop A permissions (can be explicitly granted to Shop A manager/staff)
  if (permission === 'TRADEIN_APPROVE' && actor.canApproveTradeIn) return true
  if (permission === 'RETURN_INSPECT' && actor.canInspectReturn) return true
  if (permission === 'TRANSFER_APPROVE' && actor.canApproveTransfer) return true

  return ROLE_PERMISSIONS[actor.role].has(permission)
}

export function assertPermission(
  actor: UserProfileRecord | null | undefined,
  permission: Permission,
  targetBranchId?: string,
): asserts actor is UserProfileRecord {
  if (!actor) {
    throw new Error('Authentication required. Please sign in to perform this action.')
  }
  if (actor.status !== 'ACTIVE') {
    throw new Error('This user account is archived or inactive.')
  }
  if (!hasPermission(actor, permission, targetBranchId)) {
    throw new Error(`Permission denied: ${actor.role} cannot perform ${permission}${targetBranchId ? ' for this branch' : ''}.`)
  }
}

export function canApplyDiscountPercent(
  actor: UserProfileRecord | null | undefined,
  discountPercent: number,
  ownerOverrideActor?: UserProfileRecord | null,
): { allowed: boolean; approvedBy?: string; reason?: string } {
  if (discountPercent <= 0) return { allowed: true }
  if (!actor || actor.status !== 'ACTIVE') {
    return { allowed: false, reason: 'Active staff account required for discounts.' }
  }
  if (ownerOverrideActor && hasPermission(ownerOverrideActor, 'POS_DISCOUNT_OWNER_OVERRIDE')) {
    return { allowed: true, approvedBy: ownerOverrideActor.id }
  }
  const limit = actor.maxDiscountPercent ?? DEFAULT_ROLE_DISCOUNT_LIMITS[actor.role]
  if (discountPercent <= limit) {
    return { allowed: true, approvedBy: actor.id }
  }
  return {
    allowed: false,
    reason: `Discount ${discountPercent.toFixed(1)}% exceeds your limit of ${limit}%. Owner approval is required.`,
  }
}
