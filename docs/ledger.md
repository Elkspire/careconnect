# The ledger

Every rupee that moves, or is owed, is written as a balanced transaction in
an organisation's own books (`supabase/migrations/0056_ledger.sql`). Desk
billing posts to it today. Online payments and payouts are meant to post to
the same tables; nothing does yet.

## How it works

- A transaction has two or more lines. A debit is above zero, a credit
  below, in whole rupees, and the lines add up to zero. The database checks
  this as it commits.
- An account's balance is the sum of its lines. Income and what's owed to
  others are below zero.
- Nothing is edited or deleted (a trigger refuses). Put a mistake right with
  another transaction.
- A transaction is unique by organisation, kind and source row, so posting
  the same thing twice does nothing.
- Each organisation has its own books: a practice, and CareConnect itself
  (the organisation of type `platform`). Something between the two is posted
  once in each.

In the API, call `postToLedger` (`apps/api/src/modules/ledger/ledger.ts`)
inside the database transaction that records the event. `ledgerBalances`
reads what each account stands at. No route or screen shows the ledger yet.

## What the desk posts

The lines are worked out in `apps/api/src/modules/billing/ledger-postings.ts`.

| Event | Debit | Credit |
| --- | --- | --- |
| `payment` | `cash`, `jazzcash`, `easypaisa` or `card` | `patients` |
| `visit`: a visit finishes | `patients`, `payers`, `discounts` | `service_income` at full price |
| `refund`: an advance, the visit cancelled | `patients` | `cash`, `jazzcash`, `easypaisa` or `card` |
| `refund`: a finished visit | `refunds` (off income) | the same |
| `claim`: rejected, or approved for less | `claim_shortfall` | `payers` |
| `claim`: paid | `bank` | `payers` |
| `day_close`: drawer short (the reverse if over) | `cash_over_short` | `cash` |
| `day_reopen` | the close's difference, reversed | |

- Income counts when the visit finishes, because the invoice can change
  until then. Money taken earlier is a credit on `patients`: the practice
  still owes the visit.
- A claim can move between any two statuses, so each step posts the
  difference from the last one.
- `cash` leaves out the opening float. Moving cash from the drawer to the
  bank isn't recorded in CareConnect, so it isn't here either.

## Closed days

Once a day is closed, its payments and the close itself can't be changed,
in the database as well as the API (`0057_closed_days.sql`). The owner
reopens the day, which keeps the first close, and it's closed again.

This lists every payment the ledger doesn't match. It should return nothing:

```sql
select p.id, p.amount, p.method, l.amount as in_ledger
from invoice_payments p
left join ledger_transactions t on t.kind = 'payment' and t.source_id = p.id
left join ledger_lines l on l.transaction_id = t.id and l.account = p.method::text
where l.amount is distinct from p.amount
union all
select t.source_id, null, null, l.amount
from ledger_transactions t
join ledger_lines l on l.transaction_id = t.id and l.amount > 0
where t.kind = 'payment'
  and not exists (select 1 from invoice_payments p where p.id = t.source_id);
```

## Online payments and payouts, later

The accounts and kinds for these exist. An example: Rs 2,000 paid online,
with CareConnect's commission at 5% and the payment provider's fee at 1.5%.
Both rates come from the prototypes and are placeholders.

| Kind | Practice's books | CareConnect's books |
| --- | --- | --- |
| `online_payment` | `due_from_careconnect` +1,870, `commission` +100, `gateway_fees` +30, `patients` -2,000 | `gateway` +1,970, `owed_to_partners` -1,870, `commission_income` -100 |
| `gateway_settlement` | | `bank` +1,970, `gateway` -1,970 |
| `payout` | `bank` +1,870, `due_from_careconnect` -1,870 | `owed_to_partners` +1,870, `bank` -1,870 |

- `owed_to_partners` lines name the clinic, lab or pharmacy in `partner_id`.
  What to pay one is `ledgerBalances(db, careconnectId, { partnerId })`.
- Use the payment's own id as `sourceId` in both books. A webhook sent twice
  then posts once.
- The billing e2e tests run this example through both sets of books.

## Deploying

The migration posts everything already recorded: payments, finished visits,
claims and day closes. Once the new API is live, run this once for anything
the old one took in between. It's safe to repeat:

```sql
select public.ledger_catch_up();
```
