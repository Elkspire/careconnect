# The ledger

Every rupee that moves, or is owed, is written as a balanced transaction in
an organisation's own books (`supabase/migrations/0056_ledger.sql`). Desk
billing and patients' in-app payments post to it today. Payouts are meant
to post to the same tables; nothing does yet.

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
| `payer_change`: Sehat Card applied to a finished bill | `payers` | `patients` |
| `claim`: rejected, or approved for less | `claim_shortfall` | `payers` |
| `claim`: paid | `bank` | `payers` |
| `day_close`: drawer short (the reverse if over) | `cash_over_short` | `cash` |
| `day_reopen` | the close's difference, reversed | |

- Income counts when the visit finishes, because the invoice can change
  until then. Money taken earlier is a credit on `patients`: the practice
  still owes the visit.
- A claim can move between any two statuses, so each step posts the
  difference from the last one.
- `payer_change` posts only for a bill that's already finished (one sent to
  the patient's app). On an open visit the payer just changes, and `visit`
  posts the split when it finishes.
- `cash` leaves out the opening float. Moving cash from the drawer to the
  bank isn't recorded in CareConnect, so it isn't here either.

## Closed days

Once a day is closed, its payments and the close itself can't be changed,
in the database as well as the API (`0057_closed_days.sql`). The owner
reopens the day, which keeps the first close, and it's closed again.

This lists every desk payment the ledger doesn't match (payments made in
the app post as `online_payment`, below). It should return nothing:

```sql
select p.id, p.amount, p.method, l.amount as in_ledger
from invoice_payments p
left join ledger_transactions t on t.kind = 'payment' and t.source_id = p.id
left join ledger_lines l on l.transaction_id = t.id and l.account = p.method::text
where p.online_payment_id is null and l.amount is distinct from p.amount
union all
select t.source_id, null, null, l.amount
from ledger_transactions t
join ledger_lines l on l.transaction_id = t.id and l.amount > 0
where t.kind = 'payment'
  and not exists (select 1 from invoice_payments p where p.id = t.source_id);
```

## Online payments and payouts

Patients pay bills in the app (Bills) by JazzCash, Easypaisa or card. The
money goes to CareConnect, which owes it to the practice. CareConnect takes
no commission on bills; the practice bears the payment provider's fee,
1.5% for now (`ONLINE_GATEWAY_FEE_PERCENT`, a placeholder), rounded half up.
An example, Rs 2,000 paid in the app:

| Kind | Practice's books | CareConnect's books |
| --- | --- | --- |
| `online_payment` (posted) | `due_from_careconnect` +1,970, `gateway_fees` +30, `patients` -2,000 | `gateway` +1,970, `owed_to_partners` -1,970 |
| `gateway_settlement` (later) | | `bank` +1,970, `gateway` -1,970 |
| `payout` (later) | `bank` +1,970, `due_from_careconnect` -1,970 | `owed_to_partners` +1,970, `bank` -1,970 |

- One `online_payment` per bill paid, with that bill's `invoice_payments`
  row as `sourceId` in both books, so a gateway callback sent twice posts
  once. "Pay all" for three bills posts three.
- `owed_to_partners` lines name the practice in `partner_id`. What to pay
  one is `ledgerBalances(db, careconnectId, { partnerId })`.
- In-app payments aren't in the drawer or Day close's collections by
  method; Day close shows them on their own line. The desk refunds them in
  cash (posts as a desk `refund`) or, whole, back through the provider:

  | Kind | Practice's books | CareConnect's books |
  | --- | --- | --- |
  | `refund` (through the provider) | `refunds` (or `patients` if the visit isn't finished) +amount, `due_from_careconnect` -amount | `owed_to_partners` +amount, `gateway` -amount |

- A visit paid at booking posts as an ordinary `online_payment` on the
  invoice opened when the payment is approved (a credit until the visit is
  finished).
- A late approval (the provider took the money after the request expired or
  was cancelled) that the bill still owes posts like any other payment. One
  the bill no longer owes is refunded through the provider and posts
  nothing. See [payment-webhooks.md](payment-webhooks.md).
- The commission accounts (`commission`, `commission_income`) aren't used
  yet: CareConnect takes no commission on visits paid at booking either.

## Deploying

The migration posts everything already recorded: payments, finished visits,
claims and day closes. Once the new API is live, run this once for anything
the old one took in between. It's safe to repeat:

```sql
select public.ledger_catch_up();
```
