# Final plan: the three case workflows

Agreed on 2026-12-25. Branch: `phase2-integration`. Nothing here is deployed; launch and moving the live data get their own plan.

Where this file and an older plan (`plan.md`, `case-flow-update-plan.md`, `milling-portal-plan.md`) disagree, this file wins.

## 1. The workflows

| Service | Steps |
|---|---|
| **Design Only** | Iconic validates → a designer or a centre designs → Iconic QC → the lab approves |
| **Design + Milling** | Iconic validates → a designer or a centre designs → Iconic QC → a centre mills → dispatched → delivered |
| **Milling Only** | Iconic validates the lab's file → a centre accepts and mills → dispatched → delivered |

Designing and milling are two separate assignments. They can go to the same centre or to different ones.

## 2. Decisions

| # | Topic | Decision |
|---|---|---|
| 1 | Validation and QC | Always Iconic's job. No milling without a completed QC checklist, whoever designed the case |
| 2 | Lab approval in Design + Milling | Not a step: Iconic's QC is the final approval |
| 3 | Who assigns | Admin or QC choose the designing centre; Admin, QC or a designer choose the milling centre |
| 4 | Capacity | One monthly number per centre, for milling only. Shown as used, remaining and % when assigning. Refused and moved cases are given back |
| 5 | Full centre | Warn; the person can continue after confirming, and we record who did |
| 6 | Accept or refuse | The centre answers every design and milling job. Refusing needs a reason and returns the case to Iconic. No answer in 24 hours alerts Admin and QC; nothing moves by itself |
| 7 | Moving a case after milling starts | Admin only, with a reason. The first centre is told and loses access |
| 8 | Design Only by a centre | Allowed |
| 9 | Lab's view of the design | Milled cases: after delivery only |
| 10 | Lab's view of the centre | Never shown |
| 11 | Material, shade, implant system, finish | New fields, all optional |
| 12 | Lab notes and reference images | Hidden from the centre. Iconic ticks what to share when assigning |
| 13 | Ship-to address | Saved in the lab's profile, changeable per case |
| 14 | Due date | Calculated from working days per service. The lab can add a "needed by" date, which is a request, not a promise |
| 15 | Permissions | Per lab: which services, and which products in each. Both are checked on upload |
| 16 | New labs | The lab picks services and product categories at sign-up and gets the default prices. One Admin approval activates it |
| 17 | Prices | The lab's own price first, then the default. Changing a default never changes a lab; Admin is told how many labs are below it |
| 18 | Currency | $ |
| 19 | Resuming a hold | From the beginning (Scan Received); the milling assignment is released. A design still with a centre goes back to that centre |
| 20 | Cancelling after milling starts | Admin picks no charge, full charge or a %. The amount can be invoiced |
| 21 | Billing time | Milled cases after "Delivered" |
| 22 | Remakes | Admin creates a linked case, free or charged |
| 23 | Centre costs | The cost is saved on each case when assigned, with a monthly total per centre. Payments stay outside the system |

## 3. Out of scope

- **Delivery:** couriers, tracking for the lab, delivery confirmation, parcel branding, shipping charges. "Dispatched" and "Delivered" stay as they are, set by the centre.
- Bills and payments for centres.
- Launch, and converting the live data.

## 4. Assumptions to confirm

- **Working days:** Design + Milling 7, Milling Only 5, Monday to Friday. One place in the code: `src/lib/milling/due-date.ts`.
- **Which of a centre's prices applies:** designs and mills → its Design + Milling price; only designs → its Design Only price; only mills → its Milling Only price. When it has no price for that part alone, its Design + Milling price is used.
  A centre that designs and mills costs its Design + Milling price in total: its design price for the design, the rest for the milling.
- **Default milling prices** equal the design prices today. An earlier migration (`0046`) already switched on the Design + Milling price of every product that existed then, so a lab with that service would pay only the design price for a milled product. The newer Design + Milling rows and all Milling Only rows start switched off, and labs can't order those until they are on. Set the real prices before giving a lab a milling service.
- **Monthly cost of a centre** counts the jobs it accepted and still holds. Work it did before a case was moved to another centre is not counted.
- **Design by a centre** can only start after the scan is validated.
- **Remake reason** is shown to Iconic staff only; the lab sees that a case is a remake and what it is charged.
- **Delivery** stays out of scope: a centre only sets the status "Dispatched" and "Delivered".
- Months are counted in UTC.

## 5. Problems found in the current code, fixed here

1. A Design + Milling case could be sent to milling without a completed QC checklist, or with one from an earlier round.
2. A milling centre could read the files and reference images of cases not assigned to it, and the full record (lab, notes) of its own.
3. The lab's browser received the design files of a milled case before delivery; only the page hid them.
4. A centre could set "Delivered" straight away, even while the design was still in progress.
5. Implants and Implant Bars never matched a centre's price list, so they couldn't be assigned.
6. After a hold was resumed, the old milling centre stayed attached.
7. Centres weren't told about a milling job, and labs weren't told about dispatch or delivery.

## 6. Steps

| Step | Contents |
|---|---|
| A | Database migration `0066`, shared rules with unit tests |
| B | QC gate, who may see what, order of milling steps |
| C | Accept/refuse, 24-hour alert, capacity, moving a case, centre costs, notifications |
| D | Cancellation charge, billing rules, remakes |
| E | New case fields, address, due dates, sharing notes and images |
| F | Product categories at sign-up, default price notice |
| G | Full checks (§7) |

## 7. How it is checked

- Unit tests for every rule above, and the existing tests.
- The real routes against a throwaway Postgres built from all migrations: each workflow from upload to invoice.
- Type check, lint on changed files, production build.
- Migration `0066` only adds columns. Jobs already with a centre count as accepted, so nothing in progress gets stuck.
