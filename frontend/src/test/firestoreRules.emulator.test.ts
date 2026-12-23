import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing'
import { deleteDoc, doc, getDoc, runTransaction, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const hasEmulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST)

describe.runIf(hasEmulator)('Firestore Security Rules & Financial Integrity (Emulator)', () => {
  let testEnv: RulesTestEnvironment

  const BRANCH_A = 'branch_a'
  const BRANCH_B = 'branch_b'

  const OWNER_UID = 'uid_owner'
  const ACCOUNTANT_UID = 'uid_accountant'
  const MANAGER_A_UID = 'uid_manager_a'
  const STOCK_A_UID = 'uid_stock_a'
  const SALES_A_UID = 'uid_sales_a'
  const SALES_B_UID = 'uid_sales_b'
  const INACTIVE_UID = 'uid_inactive'

  beforeAll(async () => {
    const rules = readFileSync(resolve(__dirname, '../../../firestore.rules'), 'utf8')
    const [host, portStr] = (process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080').split(':')
    testEnv = await initializeTestEnvironment({
      projectId: 'the-boys-mobile-rules-test',
      firestore: {
        rules,
        host: host || '127.0.0.1',
        port: Number(portStr) || 8080,
      },
    })
  })

  afterAll(async () => {
    await testEnv?.cleanup()
  })

  beforeEach(async () => {
    await testEnv.clearFirestore()
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore()
      await setDoc(doc(db, 'users', OWNER_UID), {
        id: OWNER_UID,
        role: 'OWNER',
        status: 'ACTIVE',
      })
      await setDoc(doc(db, 'users', ACCOUNTANT_UID), {
        id: ACCOUNTANT_UID,
        role: 'ACCOUNTANT',
        status: 'ACTIVE',
      })
      await setDoc(doc(db, 'users', MANAGER_A_UID), {
        id: MANAGER_A_UID,
        role: 'BRANCH_MANAGER',
        branchId: BRANCH_A,
        status: 'ACTIVE',
      })
      await setDoc(doc(db, 'users', STOCK_A_UID), {
        id: STOCK_A_UID,
        role: 'STOCK_STAFF',
        branchId: BRANCH_A,
        status: 'ACTIVE',
      })
      await setDoc(doc(db, 'users', SALES_A_UID), {
        id: SALES_A_UID,
        role: 'SALES_STAFF',
        branchId: BRANCH_A,
        status: 'ACTIVE',
      })
      await setDoc(doc(db, 'users', SALES_B_UID), {
        id: SALES_B_UID,
        role: 'SALES_STAFF',
        branchId: BRANCH_B,
        status: 'ACTIVE',
      })
      await setDoc(doc(db, 'users', INACTIVE_UID), {
        id: INACTIVE_UID,
        role: 'OWNER',
        status: 'INACTIVE',
      })
    })
  })

  function dbFor(uid: string) {
    return testEnv.authenticatedContext(uid).firestore()
  }

  it('enforces Owner and Accountant access and blocks inactive or unauthenticated users', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const adminDb = ctx.firestore()
      await setDoc(doc(adminDb, 'saleFinancials', 'sale_1'), {
        saleId: 'sale_1',
        branchId: BRANCH_A,
        totalAmount: 500_000,
        totalCost: 400_000,
        grossProfit: 100_000,
      })
      await setDoc(doc(adminDb, 'imeiFinancials', '356789012345671'), {
        imei: '356789012345671',
        branchId: BRANCH_A,
        acquisitionCost: 400_000,
        acquisitionCostKnown: true,
      })
      await setDoc(doc(adminDb, 'stockLedgerFinancials', 'led_1'), {
        entryId: 'led_1',
        branchId: BRANCH_A,
        unitCost: 400_000,
        costKnown: true,
      })
    })

    const ownerDb = dbFor(OWNER_UID)
    const accountantDb = dbFor(ACCOUNTANT_UID)
    const inactiveDb = dbFor(INACTIVE_UID)
    const unauthDb = testEnv.unauthenticatedContext().firestore()

    await assertSucceeds(getDoc(doc(ownerDb, 'saleFinancials', 'sale_1')))
    await assertSucceeds(getDoc(doc(ownerDb, 'imeiFinancials', '356789012345671')))
    await assertSucceeds(getDoc(doc(ownerDb, 'stockLedgerFinancials', 'led_1')))

    await assertSucceeds(getDoc(doc(accountantDb, 'saleFinancials', 'sale_1')))
    await assertSucceeds(getDoc(doc(accountantDb, 'imeiFinancials', '356789012345671')))
    await assertSucceeds(getDoc(doc(accountantDb, 'stockLedgerFinancials', 'led_1')))

    await assertFails(getDoc(doc(inactiveDb, 'saleFinancials', 'sale_1')))
    await assertFails(getDoc(doc(unauthDb, 'saleFinancials', 'sale_1')))
  })

  it('restricts financial document reads to Owner and Accountant only', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const adminDb = ctx.firestore()
      await setDoc(doc(adminDb, 'saleFinancials', 'sale_a'), {
        saleId: 'sale_a',
        branchId: BRANCH_A,
        totalCost: 200_000,
      })
      await setDoc(doc(adminDb, 'imeiFinancials', '356789012345672'), {
        imei: '356789012345672',
        branchId: BRANCH_A,
        acquisitionCost: 200_000,
      })
      await setDoc(doc(adminDb, 'stockLedgerFinancials', 'led_a'), {
        entryId: 'led_a',
        branchId: BRANCH_A,
        unitCost: 200_000,
      })
    })

    for (const uid of [MANAGER_A_UID, STOCK_A_UID, SALES_A_UID, SALES_B_UID]) {
      const userDb = dbFor(uid)
      await assertFails(getDoc(doc(userDb, 'saleFinancials', 'sale_a')))
      await assertFails(getDoc(doc(userDb, 'imeiFinancials', '356789012345672')))
      await assertFails(getDoc(doc(userDb, 'stockLedgerFinancials', 'led_a')))
    }
  })

  it('enforces financial document write immutability and role restrictions', async () => {
    const ownerDb = dbFor(OWNER_UID)
    const accountantDb = dbFor(ACCOUNTANT_UID)
    const managerDb = dbFor(MANAGER_A_UID)
    const stockDb = dbFor(STOCK_A_UID)
    const salesDb = dbFor(SALES_A_UID)

    // imeiFinancials: Stock Staff & Branch Manager can create in own branch, Sales Staff cannot
    await assertFails(
      setDoc(doc(salesDb, 'imeiFinancials', '350000000000001'), {
        imei: '350000000000001',
        branchId: BRANCH_A,
        acquisitionCost: 500_000,
      }),
    )
    await assertSucceeds(
      setDoc(doc(stockDb, 'imeiFinancials', '350000000000001'), {
        imei: '350000000000001',
        branchId: BRANCH_A,
        acquisitionCost: 500_000,
      }),
    )

    // imeiFinancials: Branch Manager & Stock Staff CANNOT overwrite finalized cost after creation
    await assertFails(
      updateDoc(doc(stockDb, 'imeiFinancials', '350000000000001'), {
        acquisitionCost: 100_000,
      }),
    )
    await assertFails(
      updateDoc(doc(managerDb, 'imeiFinancials', '350000000000001'), {
        acquisitionCost: 100_000,
      }),
    )
    // Owner & Accountant CAN adjust imeiFinancials (same branchId), delete is always denied
    await assertSucceeds(
      updateDoc(doc(accountantDb, 'imeiFinancials', '350000000000001'), {
        acquisitionCost: 480_000,
      }),
    )
    await assertFails(deleteDoc(doc(ownerDb, 'imeiFinancials', '350000000000001')))

    // stockLedgerFinancials: append-only, never updatable or deletable even by Owner/Accountant
    await assertSucceeds(
      setDoc(doc(salesDb, 'stockLedgerFinancials', 'led_immutable'), {
        entryId: 'led_immutable',
        branchId: BRANCH_A,
        unitCost: 15_000,
      }),
    )
    await assertFails(
      updateDoc(doc(ownerDb, 'stockLedgerFinancials', 'led_immutable'), {
        unitCost: 0,
      }),
    )
    await assertFails(
      updateDoc(doc(accountantDb, 'stockLedgerFinancials', 'led_immutable'), {
        unitCost: 0,
      }),
    )
    await assertFails(deleteDoc(doc(ownerDb, 'stockLedgerFinancials', 'led_immutable')))

    // saleFinancials: Sales Staff can create on sale creation, but NEVER update or delete
    await assertSucceeds(
      setDoc(doc(salesDb, 'saleFinancials', 'sale_immutable'), {
        saleId: 'sale_immutable',
        branchId: BRANCH_A,
        totalCost: 300_000,
        grossProfit: 50_000,
      }),
    )
    await assertFails(
      updateDoc(doc(salesDb, 'saleFinancials', 'sale_immutable'), {
        totalCost: 100_000,
      }),
    )
    await assertFails(
      updateDoc(doc(managerDb, 'saleFinancials', 'sale_immutable'), {
        totalCost: 100_000,
      }),
    )
    await assertSucceeds(
      updateDoc(doc(ownerDb, 'saleFinancials', 'sale_immutable'), {
        totalCost: 310_000,
      }),
    )
    await assertFails(deleteDoc(doc(ownerDb, 'saleFinancials', 'sale_immutable')))
  })

  it('enforces branch isolation and rejects missing branchId', async () => {
    const ownerDb = dbFor(OWNER_UID)
    const salesADb = dbFor(SALES_A_UID)
    const managerADb = dbFor(MANAGER_A_UID)

    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const adminDb = ctx.firestore()
      await setDoc(doc(adminDb, 'sales', 'sale_b1'), {
        branchId: BRANCH_B,
        sale: { id: 'sale_b1', branchId: BRANCH_B, totalAmount: 100_000, paidAmount: 50_000, status: 'COMPLETED' },
      })
    })

    // Unauthorized branch access (Branch A staff reading/writing Branch B)
    await assertFails(getDoc(doc(salesADb, 'sales', 'sale_b1')))
    await assertFails(
      setDoc(doc(salesADb, 'sales', 'sale_b2'), {
        branchId: BRANCH_B,
        sale: { id: 'sale_b2', branchId: BRANCH_B, totalAmount: 100_000, paidAmount: 100_000, status: 'COMPLETED' },
      }),
    )
    await assertFails(
      setDoc(doc(salesADb, 'saleFinancials', 'sale_b2'), {
        saleId: 'sale_b2',
        branchId: BRANCH_B,
        totalCost: 80_000,
      }),
    )
    await assertFails(
      setDoc(doc(managerADb, 'imeiFinancials', '350000000000099'), {
        imei: '350000000000099',
        branchId: BRANCH_B,
        acquisitionCost: 80_000,
      }),
    )

    // Missing branchId rejected even for Owner
    await assertFails(
      setDoc(doc(ownerDb, 'sales', 'sale_nob'), {
        sale: { id: 'sale_nob', totalAmount: 100_000, status: 'COMPLETED' },
      }),
    )
    await assertFails(
      setDoc(doc(ownerDb, 'saleFinancials', 'sale_nob'), {
        saleId: 'sale_nob',
        totalCost: 80_000,
      }),
    )
    await assertFails(
      setDoc(doc(ownerDb, 'imeiFinancials', '350000000000098'), {
        imei: '350000000000098',
        acquisitionCost: 80_000,
      }),
    )
    await assertFails(
      setDoc(doc(ownerDb, 'stockLedgerFinancials', 'led_nob'), {
        entryId: 'led_nob',
        unitCost: 80_000,
      }),
    )
    await assertFails(
      setDoc(doc(salesADb, 'payments', 'pay_nob'), {
        payment: { id: 'pay_nob', amount: 10_000 },
      }),
    )
  })

  it('allows Sales Staff due collection sale update and synchronization without touching saleFinancials', async () => {
    const salesADb = dbFor(SALES_A_UID)
    const ownerDb = dbFor(OWNER_UID)

    // 1. Sales Staff syncs SALE CREATE (creates sales/sale_due_1 and saleFinancials/sale_due_1)
    await assertSucceeds(
      runTransaction(salesADb, async (tx) => {
        tx.set(doc(salesADb, 'saleFinancials', 'sale_due_1'), {
          saleId: 'sale_due_1',
          branchId: BRANCH_A,
          totalAmount: 100_000,
          discountAmount: 0,
          totalCost: 70_000,
          grossProfit: 30_000,
        })
        tx.set(doc(salesADb, 'sales', 'sale_due_1'), {
          branchId: BRANCH_A,
          sale: {
            id: 'sale_due_1',
            branchId: BRANCH_A,
            totalAmount: 100_000,
            paidAmount: 40_000,
            paymentStatus: 'PARTIAL',
            status: 'COMPLETED',
          },
        })
      }),
    )

    // 2. Sales Staff CANNOT alter totalAmount, status, branchId, or inject totalCost on sale update
    await assertFails(
      setDoc(
        doc(salesADb, 'sales', 'sale_due_1'),
        {
          branchId: BRANCH_A,
          sale: {
            id: 'sale_due_1',
            branchId: BRANCH_A,
            totalAmount: 80_000,
            paidAmount: 80_000,
            paymentStatus: 'PAID',
            status: 'COMPLETED',
          },
        },
        { merge: true },
      ),
    )
    await assertFails(
      setDoc(
        doc(salesADb, 'sales', 'sale_due_1'),
        {
          branchId: BRANCH_A,
          sale: {
            id: 'sale_due_1',
            branchId: BRANCH_A,
            totalAmount: 100_000,
            paidAmount: 100_000,
            paymentStatus: 'PAID',
            status: 'VOIDED',
          },
        },
        { merge: true },
      ),
    )
    await assertFails(
      setDoc(
        doc(salesADb, 'sales', 'sale_due_1'),
        {
          branchId: BRANCH_A,
          sale: {
            id: 'sale_due_1',
            branchId: BRANCH_A,
            totalAmount: 100_000,
            paidAmount: 100_000,
            paymentStatus: 'PAID',
            status: 'COMPLETED',
            totalCost: 10_000,
          },
        },
        { merge: true },
      ),
    )

    // 3. Sales Staff CAN sync due collection (payment + sale paidAmount/paymentStatus update) without touching saleFinancials
    await assertSucceeds(
      runTransaction(salesADb, async (tx) => {
        tx.set(doc(salesADb, 'payments', 'pay_due_2'), {
          branchId: BRANCH_A,
          payment: {
            id: 'pay_due_2',
            branchId: BRANCH_A,
            referenceType: 'CUSTOMER_COLLECTION',
            referenceId: 'sale_due_1',
            amount: 60_000,
          },
        })
        tx.set(
          doc(salesADb, 'sales', 'sale_due_1'),
          {
            branchId: BRANCH_A,
            sale: {
              id: 'sale_due_1',
              branchId: BRANCH_A,
              totalAmount: 100_000,
              paidAmount: 100_000,
              paymentStatus: 'PAID',
              status: 'COMPLETED',
            },
            idempotencyKey: 'due-collect-1',
            syncedAt: '2026-12-23T04:00:00.000Z',
          },
          { merge: true },
        )
      }),
    )

    // 4. Verify saleFinancials remained untouched and immutable
    const finSnap = await assertSucceeds(getDoc(doc(ownerDb, 'saleFinancials', 'sale_due_1')))
    expect(finSnap.data()?.totalCost).toBe(70_000)
    expect(finSnap.data()?.grossProfit).toBe(30_000)
  })
})
