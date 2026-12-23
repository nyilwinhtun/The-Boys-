import {
  LOCAL_DEVICE_ID,
  buildAuditLogRecord,
  buildSyncOutboxRecord,
  createLocalId,
  createOutboxIdempotencyKey,
  db,
} from '../../data/local'
import type {
  CashAccountRecord,
  CashSessionRecord,
  CustomerRecord,
  ExpenseRecord,
  PaymentDirection,
  PaymentMethod,
  PaymentRecord,
  PaymentReferenceType,
  UserProfileRecord,
} from '../../data/local/types'
import { getBusinessDateString } from '../../lib/date'
import { assertWholeMmk } from '../../lib/money'
import { assertPermission } from '../../services/permissions'

const PAYMENT_METHODS: PaymentMethod[] = ['CASH', 'KBZPAY', 'WAVEPAY']

export async function ensureBranchCashAccountsInTransaction(
  branchId: string,
  branchCode: string,
  branchName: string,
): Promise<CashAccountRecord[]> {
  const existing = await db.cashAccounts.where('branchId').equals(branchId).toArray()
  const byMethod = new Map(existing.map((a) => [a.method, a]))
  const result: CashAccountRecord[] = []
  const now = new Date().toISOString()

  for (const method of PAYMENT_METHODS) {
    const found = byMethod.get(method)
    if (found) {
      result.push(found)
      continue
    }
    const label = method === 'CASH' ? 'Cash Drawer' : method === 'KBZPAY' ? 'KBZPay' : 'WavePay'
    const account: CashAccountRecord = {
      id: createLocalId('acct'),
      code: `${method}-${branchCode}`.toUpperCase(),
      name: `${branchName} · ${label}`,
      branchId,
      method,
      openingBalance: 0,
      status: 'ACTIVE',
      createdAt: now,
      updatedAt: now,
    }
    await db.cashAccounts.add(account)
    await db.syncOutbox.add(
      buildSyncOutboxRecord({
        idempotencyKey: createOutboxIdempotencyKey('acct', 'CASH_ACCOUNT', account.id, 'CREATE'),
        entityType: 'CASH_ACCOUNT',
        entityId: account.id,
        operation: 'CREATE',
        payload: { account },
        createdAt: now,
      }),
    )
    result.push(account)
  }
  return result
}

export async function ensureBranchCashAccounts(branchId: string): Promise<CashAccountRecord[]> {
  const branch = await db.branches.get(branchId)
  if (!branch) throw new Error('Branch not found.')
  return db.transaction('rw', db.cashAccounts, db.syncOutbox, () =>
    ensureBranchCashAccountsInTransaction(branch.id, branch.code, branch.name),
  )
}

export interface PaymentWriteInput {
  idempotencyKey: string
  referenceType: PaymentReferenceType
  referenceId: string
  branchId: string
  accountId: string
  method: PaymentMethod
  direction: PaymentDirection
  amount: number
  referenceNumber?: string
  note?: string
  isReversal?: boolean
  reversedPaymentId?: string
  actorId: string
  occurredAt?: string
}

export async function recordPaymentInTransaction(input: PaymentWriteInput): Promise<PaymentRecord> {
  assertWholeMmk(input.amount, 'Payment amount')
  if (input.amount <= 0) throw new Error('Payment amount must be greater than zero.')
  const key = input.idempotencyKey.trim()
  if (!key) throw new Error('Payment idempotencyKey is required.')

  const existing = await db.payments.where('idempotencyKey').equals(key).first()
  if (existing) {
    if (
      existing.referenceId !== input.referenceId
      || existing.amount !== input.amount
      || existing.direction !== input.direction
    ) {
      throw new Error('Duplicate payment idempotencyKey with mismatched payload.')
    }
    return existing
  }

  const now = new Date().toISOString()
  const occurredAt = input.occurredAt ?? now
  const payment: PaymentRecord = {
    id: createLocalId('pay'),
    idempotencyKey: key,
    referenceType: input.referenceType,
    referenceId: input.referenceId,
    branchId: input.branchId,
    accountId: input.accountId,
    method: input.method,
    direction: input.direction,
    amount: input.amount,
    ...(input.referenceNumber?.trim() ? { referenceNumber: input.referenceNumber.trim() } : {}),
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    ...(input.isReversal ? { isReversal: true } : {}),
    ...(input.reversedPaymentId ? { reversedPaymentId: input.reversedPaymentId } : {}),
    actorId: input.actorId,
    occurredAt,
    recordedAt: now,
  }

  await db.payments.add(payment)
  await db.auditLogs.add(
    buildAuditLogRecord({
      entityType: 'PAYMENT',
      entityId: payment.id,
      action: 'CREATE',
      actorId: input.actorId,
      deviceId: LOCAL_DEVICE_ID,
      occurredAt,
      after: { ...payment },
      ...(input.note ? { reason: input.note } : {}),
    }),
  )
  await db.syncOutbox.add(
    buildSyncOutboxRecord({
      idempotencyKey: `payment:${key}`,
      entityType: 'PAYMENT',
      entityId: payment.id,
      operation: 'CREATE',
      payload: { payment },
      createdAt: now,
    }),
  )
  return payment
}

export async function getCashAccountBalances(branchId?: string): Promise<
  Array<CashAccountRecord & { currentBalance: number; totalIn: number; totalOut: number; totalExpenses: number }>
> {
  const [accounts, payments, expenses] = await Promise.all([
    branchId ? db.cashAccounts.where('branchId').equals(branchId).toArray() : db.cashAccounts.toArray(),
    branchId ? db.payments.where('branchId').equals(branchId).toArray() : db.payments.toArray(),
    branchId ? db.expenses.where('branchId').equals(branchId).toArray() : db.expenses.toArray(),
  ])

  return accounts.map((acct) => {
    let totalIn = 0
    let totalOut = 0
    for (const p of payments) {
      if (p.accountId !== acct.id) continue
      if (p.direction === 'IN') totalIn += p.amount
      else totalOut += p.amount
    }
    let totalExpenses = 0
    for (const e of expenses) {
      if (e.accountId !== acct.id) continue
      totalExpenses += e.isReversal ? -e.amount : e.amount
    }
    const currentBalance = acct.openingBalance + totalIn - totalOut - totalExpenses
    return { ...acct, currentBalance, totalIn, totalOut, totalExpenses }
  })
}

export async function setAccountOpeningBalance(
  accountId: string,
  openingBalance: number,
  actor: UserProfileRecord,
): Promise<CashAccountRecord> {
  assertPermission(actor, 'ACCOUNTING_MANAGE')
  assertWholeMmk(openingBalance, 'Opening balance')

  return db.transaction('rw', db.cashAccounts, db.auditLogs, db.syncOutbox, async () => {
    const acct = await db.cashAccounts.get(accountId)
    if (!acct) throw new Error('Cash account not found.')
    const now = new Date().toISOString()
    const updated: CashAccountRecord = { ...acct, openingBalance, updatedAt: now }
    await db.cashAccounts.put(updated)
    await db.auditLogs.add(
      buildAuditLogRecord({
        entityType: 'CASH_ACCOUNT',
        entityId: acct.id,
        action: 'UPDATE',
        actorId: actor.id,
        occurredAt: now,
        before: { openingBalance: acct.openingBalance },
        after: { openingBalance },
        reason: 'Opening balance updated',
      }),
    )
    await db.syncOutbox.add(
      buildSyncOutboxRecord({
        idempotencyKey: createOutboxIdempotencyKey('acct', 'CASH_ACCOUNT', acct.id, 'UPDATE', now),
        entityType: 'CASH_ACCOUNT',
        entityId: acct.id,
        operation: 'UPDATE',
        payload: { account: updated },
        createdAt: now,
      }),
    )
    return updated
  })
}

export interface RecordExpenseInput {
  branchId: string
  accountId: string
  category: string
  description: string
  amount: number
  occurredAt?: string
}

export async function recordExpense(input: RecordExpenseInput, actor: UserProfileRecord): Promise<ExpenseRecord> {
  assertPermission(actor, 'EXPENSE_RECORD', input.branchId)
  assertWholeMmk(input.amount, 'Expense amount')
  if (input.amount <= 0) throw new Error('Expense amount must be greater than zero.')
  if (!input.category.trim() || !input.description.trim()) {
    throw new Error('Expense category and description are required.')
  }

  return db.transaction('rw', db.cashAccounts, db.expenses, db.auditLogs, db.syncOutbox, async () => {
    const acct = await db.cashAccounts.get(input.accountId)
    if (!acct || acct.branchId !== input.branchId) {
      throw new Error('Selected payment account does not belong to this branch.')
    }
    const now = new Date().toISOString()
    const expense: ExpenseRecord = {
      id: createLocalId('exp'),
      branchId: input.branchId,
      accountId: acct.id,
      method: acct.method,
      category: input.category.trim(),
      description: input.description.trim(),
      amount: input.amount,
      recordedBy: actor.id,
      occurredAt: input.occurredAt ?? now,
      recordedAt: now,
    }
    await db.expenses.add(expense)
    await db.auditLogs.add(
      buildAuditLogRecord({
        entityType: 'EXPENSE',
        entityId: expense.id,
        action: 'CREATE',
        actorId: actor.id,
        occurredAt: expense.occurredAt,
        after: { ...expense },
      }),
    )
    await db.syncOutbox.add(
      buildSyncOutboxRecord({
        idempotencyKey: createOutboxIdempotencyKey('exp', 'EXPENSE', expense.id, 'CREATE'),
        entityType: 'EXPENSE',
        entityId: expense.id,
        operation: 'CREATE',
        payload: { expense },
        createdAt: now,
      }),
    )
    return expense
  })
}

export async function reverseExpense(
  expenseId: string,
  reason: string,
  actor: UserProfileRecord,
): Promise<ExpenseRecord> {
  assertPermission(actor, 'ACCOUNTING_MANAGE')
  if (!reason.trim()) throw new Error('Reversal reason is required.')

  return db.transaction('rw', db.expenses, db.auditLogs, db.syncOutbox, async () => {
    const original = await db.expenses.get(expenseId)
    if (!original) throw new Error('Expense record not found.')
    if (original.isReversal) throw new Error('Cannot reverse a reversal entry.')

    const existingReversal = await db.expenses
      .filter((e) => e.reversedExpenseId === original.id)
      .first()
    if (existingReversal) throw new Error('This expense has already been reversed.')

    const now = new Date().toISOString()
    const reversal: ExpenseRecord = {
      id: createLocalId('exp'),
      branchId: original.branchId,
      accountId: original.accountId,
      method: original.method,
      category: original.category,
      description: `REVERSAL: ${original.description} (${reason.trim()})`,
      amount: original.amount,
      isReversal: true,
      reversedExpenseId: original.id,
      recordedBy: actor.id,
      occurredAt: now,
      recordedAt: now,
    }
    await db.expenses.add(reversal)
    await db.auditLogs.add(
      buildAuditLogRecord({
        entityType: 'EXPENSE',
        entityId: reversal.id,
        action: 'VOID',
        actorId: actor.id,
        occurredAt: now,
        after: { ...reversal },
        reason: reason.trim(),
      }),
    )
    await db.syncOutbox.add(
      buildSyncOutboxRecord({
        idempotencyKey: createOutboxIdempotencyKey('exp', 'EXPENSE', reversal.id, 'CREATE'),
        entityType: 'EXPENSE',
        entityId: reversal.id,
        operation: 'CREATE',
        payload: { expense: reversal },
        createdAt: now,
      }),
    )
    return reversal
  })
}

export async function closeDailyCashSession(
  input: {
    branchId: string
    accountId: string
    actualClosingBalance: number
    notes?: string
  },
  actor: UserProfileRecord,
): Promise<CashSessionRecord> {
  assertPermission(actor, 'CASH_CLOSE', input.branchId)
  assertWholeMmk(input.actualClosingBalance, 'Actual closing balance')

  const balances = await getCashAccountBalances(input.branchId)
  const acct = balances.find((b) => b.id === input.accountId)
  if (!acct) throw new Error('Cash account not found for this branch.')

  const now = new Date().toISOString()
  const session: CashSessionRecord = {
    id: createLocalId('csess'),
    branchId: input.branchId,
    accountId: acct.id,
    businessDate: getBusinessDateString(now),
    openingBalance: acct.openingBalance,
    expectedClosingBalance: acct.currentBalance,
    actualClosingBalance: input.actualClosingBalance,
    discrepancyAmount: input.actualClosingBalance - acct.currentBalance,
    status: 'CLOSED',
    openedBy: actor.id,
    closedBy: actor.id,
    ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
    openedAt: now,
    closedAt: now,
  }

  await db.transaction('rw', db.cashSessions, db.auditLogs, db.syncOutbox, async () => {
    await db.cashSessions.add(session)
    await db.auditLogs.add(
      buildAuditLogRecord({
        entityType: 'CASH_SESSION',
        entityId: session.id,
        action: 'CREATE',
        actorId: actor.id,
        occurredAt: now,
        after: { ...session },
        reason: input.notes?.trim() || 'Daily cash closing recorded',
      }),
    )
    await db.syncOutbox.add(
      buildSyncOutboxRecord({
        idempotencyKey: createOutboxIdempotencyKey('csess', 'CASH_SESSION', session.id, 'CREATE'),
        entityType: 'CASH_SESSION',
        entityId: session.id,
        operation: 'CREATE',
        payload: { session },
        createdAt: now,
      }),
    )
  })
  return session
}

export async function createCustomer(
  input: { name: string; phone?: string; address?: string; creditLimit?: number },
  actorId: string,
): Promise<CustomerRecord> {
  const name = input.name.trim()
  if (!name) throw new Error('Customer name is required.')
  if (input.creditLimit !== undefined) assertWholeMmk(input.creditLimit, 'Credit limit')

  const now = new Date().toISOString()
  const customer: CustomerRecord = {
    id: createLocalId('cust'),
    name,
    ...(input.phone?.trim() ? { phone: input.phone.trim() } : {}),
    ...(input.address?.trim() ? { address: input.address.trim() } : {}),
    ...(input.creditLimit !== undefined ? { creditLimit: input.creditLimit } : {}),
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: now,
  }

  await db.transaction('rw', db.customers, db.auditLogs, db.syncOutbox, async () => {
    await db.customers.add(customer)
    await db.auditLogs.add(
      buildAuditLogRecord({
        entityType: 'CUSTOMER',
        entityId: customer.id,
        action: 'CREATE',
        actorId,
        occurredAt: now,
        after: { ...customer },
      }),
    )
    await db.syncOutbox.add(
      buildSyncOutboxRecord({
        idempotencyKey: createOutboxIdempotencyKey('cust', 'CUSTOMER', customer.id, 'CREATE'),
        entityType: 'CUSTOMER',
        entityId: customer.id,
        operation: 'CREATE',
        payload: { customer },
        createdAt: now,
      }),
    )
  })
  return customer
}

export async function listCustomers(): Promise<CustomerRecord[]> {
  const rows = await db.customers.where('status').equals('ACTIVE').toArray()
  return rows.sort((a, b) => a.name.localeCompare(b.name))
}
