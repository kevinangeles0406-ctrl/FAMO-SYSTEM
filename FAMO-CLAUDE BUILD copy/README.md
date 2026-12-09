# FAMO Inventory & Borrowing Request System

Web-based inventory and borrowing-request system for the **PUP Maragondon Facility
Management Office (FMO)**. Faculty and students browse office equipment, submit
borrow requests, and track them through approval, release, and return — while FMO
admins manage stock, review requests, and export reports.

Design follows the visual style of the [FAMO](https://github.com/kevinangeles0406-ctrl/FAMO)
reference project (maroon/gold palette, card layout, Inter typography).

## Tech stack

| Layer    | Technology                                    |
|----------|-----------------------------------------------|
| Backend  | Node.js + Express 4                           |
| Database | MySQL 8 (via `mysql2`)                        |
| Frontend | Vanilla HTML/CSS/JS SPA (no build step)       |
| Auth     | School ID + password, bcrypt-hashed, session  |
| Reports  | CSV + PDF (pdfkit)                            |

## Roles

- **Borrower — Student**: max 7-day loans; must provide subject/activity and the
  faculty member in charge.
- **Borrower — Faculty**: max 30-day loans.
- **Admin (FMO staff)**: full inventory, request review, release/return, user
  management, and reports.

## Request workflow

```mermaid
flowchart TD
    A[Borrower submits request] --> B[Pending]
    B -->|Admin approves| C[Approved<br/>stock reserved]
    B -->|Admin rejects + reason| D[Rejected]
    B -->|Borrower cancels| E[Cancelled]
    C -->|Admin releases items| F[Borrowed<br/>stock marked out]
    F -->|Past return date| G[Overdue - flagged automatically]
    F -->|Admin receives return| H{All items<br/>accounted for?}
    G --> H
    H -->|Yes| I[Returned]
    H -->|No - partial| F
    I -. good condition .-> J[Back to available stock]
    I -. damaged .-> K[Under repair]
    I -. lost .-> L[Deducted from total stock]
```

Business rules enforced server-side on every route:

- Students must supply **subject/activity** and **faculty in charge**.
- Per-item `max_qty_per_request` and `max_borrow_days`, further capped by role
  (student 7 days, faculty 30 days).
- Quantity validated against **available stock** and against **stock committed
  to overlapping approved/borrowed requests** for the requested dates.
- Users with **overdue items** cannot submit new requests; admins can block
  accounts entirely.
- All stock mutations happen inside **DB transactions** (`BEGIN … COMMIT`).

## Database schema (ER)

```mermaid
erDiagram
    users ||--o{ requests : submits
    users ||--o{ notifications : receives
    users ||--o{ audit_log : performs
    categories ||--o{ items : groups
    items ||--o{ request_items : "requested as"
    requests ||--o{ request_items : contains
    requests ||--o| releases : "released via"
    releases ||--o{ release_items : details
    request_items ||--o{ release_items : "released qty"
    requests ||--o| return_records : "returned via"
    return_records ||--o{ return_items : details
    request_items ||--o{ return_items : "returned qty + condition"

    users {
        int id PK
        varchar school_id UK
        varchar full_name
        enum role "admin|faculty|student"
        varchar password_hash
        tinyint is_blocked
    }
    items {
        int id PK
        int category_id FK
        int total_qty
        int available_qty
        int reserved_qty
        int borrowed_qty
        int under_repair_qty
        int lost_qty
        int max_qty_per_request
        int max_borrow_days
    }
    requests {
        int id PK
        int user_id FK
        date date_needed
        date return_date
        enum status "pending|approved|rejected|borrowed|returned|cancelled"
        varchar rejection_reason
        int reviewed_by FK
    }
    request_items {
        int id PK
        int request_id FK
        int item_id FK
        int quantity
        int returned_good
        int returned_damaged
        int returned_lost
    }
    return_items {
        int id PK
        int return_id FK
        int request_item_id FK
        int quantity
        enum condition "good|damaged|lost"
    }
```

`overdue` is **computed on read** (`status='borrowed' AND return_date < today`)
— never stored — and a scheduled job (startup + hourly) notifies borrowers.

## Setup

### Prerequisites

- Node.js 18+
- MySQL 8 (local install **or** Docker — see below)

> **This machine already has a portable runtime** installed at `~/famo-runtime`
> (Node v22 + MySQL 8.4, no admin rights needed). Just run `./start.command`.

### 1. Database

Option A — Docker:

```bash
docker compose up -d        # starts MySQL on :3306 (root / rootpassword)
```

Option B — portable runtime (already installed on this machine):

```bash
./start.command             # starts MySQL from ~/famo-runtime, then the app
./stop.command              # stops MySQL when done
```

Option C — local MySQL: create the database and user yourself.

### 2. Configure environment

```bash
cp .env.example .env
# edit .env with your MySQL credentials
```

### 3. Install, seed, run

```bash
npm install
npm run seed      # creates schema + sample catalog + demo users
npm start         # http://localhost:3000
```

### Default accounts

| Role     | School ID   | Password     |
|----------|-------------|--------------|
| Admin    | `admin`     | `admin123`   |
| Faculty  | `FAC-0001`  | `faculty123` |
| Student  | `2023-1001` | `student123` |

> Change the admin password after first login (there is no self-service password
> reset in this version).

## Project structure

```
├── server/
│   ├── index.js            # Express app, session, static hosting, overdue job
│   ├── db.js               # mysql2 pool + transaction helper + role limits
│   ├── lib.js              # audit log, notifications, availability checks
│   ├── middleware.js       # auth, RBAC, input validation
│   └── routes/
│       ├── auth.js         # register / login / logout / me
│       ├── borrower.js     # catalog, requests, notifications
│       └── admin.js        # dashboard, inventory, review, release/return, users, reports
├── db/
│   ├── schema.sql          # full DDL (tables, FKs, checks, indexes)
│   ├── migrations/         # incremental migrations for existing databases
│   ├── seed.sql            # departments, categories + sample items
│   └── seed-runner.js      # applies schema + seed + hashed demo users
├── public/
│   ├── index.html
│   ├── css/style.css       # FAMO-style theme (maroon/gold, responsive)
│   └── js/app.js           # SPA router + all views
└── docker-compose.yml
```

## API overview

| Method | Path                                  | Access    | Purpose                        |
|--------|---------------------------------------|-----------|--------------------------------|
| POST   | `/api/auth/register`                  | public    | borrower signup               |
| POST   | `/api/auth/login` / `/logout`         | public    | session auth                  |
| GET    | `/api/items`, `/api/categories`       | auth      | catalog                        |
| POST   | `/api/requests`                       | borrower  | submit request                 |
| GET    | `/api/requests` `/:id`                | borrower  | own requests                   |
| POST   | `/api/requests/:id/cancel`            | borrower  | cancel pending                 |
| GET    | `/api/notifications`                  | auth      | alerts                         |
| GET    | `/api/admin/dashboard`                | admin     | stats                          |
| CRUD   | `/api/admin/items`, `/categories`     | admin     | inventory                      |
| POST   | `/api/admin/items/:id/adjust`         | admin     | manual stock correction        |
| GET    | `/api/admin/requests` `/:id`          | admin     | review queue                   |
| POST   | `/api/admin/requests/:id/approve`     | admin     | reserve stock                  |
| POST   | `/api/admin/requests/:id/reject`      | admin     | reject (reason required)       |
| POST   | `/api/admin/requests/:id/release`     | admin     | hand items out                 |
| POST   | `/api/admin/requests/:id/return`      | admin     | receive return (partial OK)    |
| GET    | `/api/admin/users`                    | admin     | accounts                       |
| POST   | `/api/admin/users/:id/block`          | admin     | block/unblock                  |
| GET    | `/api/admin/reports?type=&format=`    | admin     | CSV / PDF export               |

## Notes for defense

- **Transactions**: approve, release, and return each run inside a single DB
  transaction with `SELECT … FOR UPDATE`, so stock counters cannot drift.
- **Overdue**: computed on every query (`borrowed` + past `return_date`) and
  pushed to borrowers by an hourly sweep — no stored flag to get stale.
- **Audit trail**: every status change is written to `audit_log` with actor,
  action, entity, and details.
