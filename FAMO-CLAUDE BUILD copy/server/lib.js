const { pool } = require('./db');

// ---------- audit log ----------
async function audit(conn, userId, action, entityType, entityId, details = null) {
  const c = conn || pool;
  await c.execute(
    'INSERT INTO audit_log (user_id, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?)',
    [userId, action, entityType, entityId, details ? JSON.stringify(details) : null]
  );
}

async function notify(conn, userId, type, message, requestId = null) {
  const c = conn || pool;
  await c.execute(
    'INSERT INTO notifications (user_id, type, message, request_id) VALUES (?, ?, ?, ?)',
    [userId, type, message, requestId]
  );
}

// ---------- request status helpers ----------
// 'overdue' is computed, never stored: a borrowed request past its return_date.
const OVERDUE_SQL = `(r.status = 'borrowed' AND r.return_date < CURDATE())`;

function effectiveStatus(row) {
  if (row.status === 'borrowed' && row.return_date && row.return_date < todayStr()) return 'overdue';
  return row.status;
}
function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

// Outstanding (not yet returned) quantity of a request_item.
const REMAINING_SQL = '(ri.quantity - ri.returned_good - ri.returned_damaged - ri.returned_lost)';

// ---------- availability ----------
// An item is lendable for period [start,end] when:
//   requested qty <= available_qty (global stock not committed anywhere), AND
//   requested qty + overlapping committed qty <= lendable base for the period.
// Committed = outstanding quantities on approved/borrowed requests whose
// date ranges overlap [start,end].
async function checkAvailability(conn, itemId, startDate, endDate, qty, excludeRequestId = null) {
  const c = conn || pool;
  const [items] = await c.execute(
    'SELECT total_qty, available_qty, under_repair_qty, lost_qty FROM items WHERE id = ? AND is_active = 1',
    [itemId]
  );
  if (!items.length) throw httpErr('Item not found or inactive');
  const item = items[0];

  if (qty > item.available_qty) {
    throw httpErr(`Only ${item.available_qty} unit(s) of this item are currently available`);
  }

  const [rows] = await c.execute(
    `SELECT COALESCE(SUM(${REMAINING_SQL}),0) AS committed
     FROM request_items ri
     JOIN requests r ON r.id = ri.request_id
     WHERE ri.item_id = ?
       AND r.status IN ('approved','borrowed')
       AND r.date_needed <= ? AND r.return_date >= ?
       ${excludeRequestId ? 'AND r.id != ?' : ''}`,
    excludeRequestId ? [itemId, endDate, startDate, excludeRequestId] : [itemId, endDate, startDate]
  );
  // total_qty already excludes lost units (they are deducted on return),
  // so the lendable base is total minus units sitting in repair.
  const lendableBase = item.total_qty - item.under_repair_qty;
  const committed = Number(rows[0].committed);
  if (committed + qty > lendableBase) {
    throw httpErr(
      `Not enough stock for the requested dates (${lendableBase - committed} available in that period)`
    );
  }
  return item;
}

function httpErr(msg, statusCode = 400) {
  return Object.assign(new Error(msg), { statusCode });
}

// ---------- overdue sweep ----------
// Flags borrowers with overdue items: inserts one 'overdue' notification per
// request (deduplicated). Runs on a schedule and at startup.
async function flagOverdue() {
  const [rows] = await pool.execute(
    `SELECT DISTINCT r.id AS request_id, r.user_id
     FROM requests r
     WHERE r.status = 'borrowed' AND r.return_date < CURDATE()`
  );
  for (const row of rows) {
    const [existing] = await pool.execute(
      `SELECT id FROM notifications WHERE request_id = ? AND type = 'overdue' LIMIT 1`,
      [row.request_id]
    );
    if (existing.length) continue;
    await notify(pool, row.user_id, 'overdue',
      `Borrowing request #${row.request_id} is overdue. Please return the items to the FMO.`,
      row.request_id);
    await audit(null, null, 'overdue_flagged', 'request', row.request_id);
  }
  return rows.length;
}

// Does this user currently have overdue (unreturned, past-due) items?
async function hasOverdueItems(userId) {
  const [rows] = await pool.execute(
    `SELECT COUNT(*) AS n FROM requests
     WHERE user_id = ? AND status = 'borrowed' AND return_date < CURDATE()`,
    [userId]
  );
  return Number(rows[0].n) > 0;
}

module.exports = {
  audit, notify, effectiveStatus, OVERDUE_SQL, REMAINING_SQL,
  checkAvailability, flagOverdue, hasOverdueItems,
};
