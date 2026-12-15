import type { PatientPayer } from '@careconnect/shared-types';
import { and, eq, sql } from 'drizzle-orm';
import type { Database } from '../../common/database/database.module';
import {
  ledgerLines,
  ledgerTransactions,
  type LedgerAccount,
  type LedgerTransactionKind,
} from '../../common/database/schema';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** A debit is above zero, a credit below. Whole rupees. */
export interface LedgerLine {
  account: LedgerAccount;
  amount: number;
  /** On `payers`, and only there: who owes it. */
  payer?: PatientPayer;
  /** On `owed_to_partners`, and only there: the organisation it's owed to. */
  partnerId?: string;
}

export interface LedgerPosting {
  /** Whose books. */
  organisationId: string;
  clinicId?: string | null;
  kind: LedgerTransactionKind;
  /** The row that caused it; posting it twice does nothing. */
  sourceId: string;
  /** When the money moved or was earned; now if left out. */
  occurredAt?: Date;
  createdBy: string | null;
  lines: readonly LedgerLine[];
}

/**
 * Writes a transaction to an organisation's books (0056_ledger.sql), in
 * the same database transaction as whatever it records, so neither is kept
 * without the other. Lines of 0 are dropped, and nothing is written if
 * that's all of them. False if there was nothing new to post.
 */
export async function postToLedger(
  tx: Tx,
  { lines, ...posting }: LedgerPosting,
): Promise<boolean> {
  const real = lines.filter((l) => l.amount !== 0);
  const off = real.reduce((sum, l) => sum + l.amount, 0);
  // The database checks this too, but only as it commits.
  if (off !== 0) {
    throw new Error(`Ledger ${posting.kind} is off balance by ${off}`);
  }
  if (real.length === 0) return false;
  const [row] = await tx
    .insert(ledgerTransactions)
    .values(posting)
    .onConflictDoNothing({
      target: [
        ledgerTransactions.organisationId,
        ledgerTransactions.kind,
        ledgerTransactions.sourceId,
      ],
    })
    .returning({ id: ledgerTransactions.id });
  if (!row) return false;
  await tx
    .insert(ledgerLines)
    .values(real.map((l) => ({ ...l, transactionId: row.id })));
  return true;
}

/**
 * What each account in an organisation's books stands at: debits less
 * credits, so income and what's owed to others are below zero. With
 * `partnerId`, only the lines about that partner. Accounts never used are
 * left out.
 */
export async function ledgerBalances(
  db: Database | Tx,
  organisationId: string,
  { partnerId }: { partnerId?: string } = {},
): Promise<Partial<Record<LedgerAccount, number>>> {
  const rows = await db
    .select({
      account: ledgerLines.account,
      balance: sql<number>`sum(${ledgerLines.amount})`.mapWith(Number),
    })
    .from(ledgerLines)
    .innerJoin(
      ledgerTransactions,
      eq(ledgerTransactions.id, ledgerLines.transactionId),
    )
    .where(
      and(
        eq(ledgerTransactions.organisationId, organisationId),
        partnerId ? eq(ledgerLines.partnerId, partnerId) : undefined,
      ),
    )
    .groupBy(ledgerLines.account);
  return Object.fromEntries(rows.map((r) => [r.account, r.balance]));
}
