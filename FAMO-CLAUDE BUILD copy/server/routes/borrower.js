const express = require('express');
const { pool, tx, ROLE_MAX_DAYS } = require('../db');
const { requireAuth, isBorrower, v, h, httpError } = require('../middleware');
const { audit, notify, checkAvailability, hasOverdueItems, effectiveStatus, REMAINING_SQL, flagOverdue } = require('../lib');

const router = express.Router();
router.use(requireAuth);

const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400000) + 1;

// GET /api/items?category_id=&q=  — catalog with stock levels
router.get('/items', h(async (req, res) => {
  const params = [];
  let where = 'WHERE i.is_active = 1';
  if (req.query.category_id) { where += ' AND i.category_id = ?'; params.push(Number(req.query.category_id)); }
  if (req.query.q) { where += ' AND (i.name LIKE ? OR i.description LIKE ?)'; const q = `%${req.query.q}%`; params.push(q, q); }
  const [rows] = await pool.execute(
    `SELECT i.id, i.name, i.description, i.category_id, c.name AS category,
            i.total_qty, i.available_qty, i.reserved_qty, i.borrowed_qty,
            i.under_repair_qty, i.lost_qty, i.max_qty_per_request, i.max_borrow_days
     FROM items i JOIN categories c ON c.id = i.category_id
     ${where} ORDER BY c.name, i.name`, params);
  res.json({ items: rows });
}));

// GET /api/categories
router.get('/categories', h(async (req, res) => {
  const [rows] = await pool.execute('SELECT * FROM categories ORDER BY name');
  res.json({ categories: rows });
}));

// POST /api/requests — submit a borrow request
router.post('/requests', h(async (req, res) => {
  const user = req.session.user;
  if (!isBorrower(user)) throw httpError('Only faculty and student accounts can borrow items', 403);

  const [urows] = await pool.execute('SELECT is_blocked FROM users WHERE id = ?', [user.id]);
  if (urows[0].is_blocked) throw httpError('Your account is blocked. Please contact the FMO.', 403);
  if (await hasOverdueItems(user.id)) {
    throw httpError('You have overdue items. Return them before submitting a new request.', 403);
  }

  const purpose = v.str(req.body.purpose, 'Purpose', { max: 500 });
  const subject = v.str(req.body.subject, 'Subject / activity', { max: 150, required: false });
  const faculty_in_charge = v.str(req.body.faculty_in_charge, 'Faculty in charge', { max: 150, required: false });
  const date_needed = v.date(req.body.date_needed, 'Date needed');
  const return_date = v.date(req.body.return_date, 'Return date');
  if (return_date < date_needed) throw httpError('Return date cannot be before the date needed');
  if (date_needed < new Date().toISOString().slice(0, 10)) throw httpError('Date needed cannot be in the past');

  // Students must state the subject/activity and the faculty member in charge.
  if (user.role === 'student') {
    if (!subject) throw httpError('Students must provide the subject or activity');
    if (!faculty_in_charge) throw httpError('Students must provide the name of the faculty member in charge');
  }

  const periodDays = daysBetween(date_needed, return_date);
  const roleMax = ROLE_MAX_DAYS[user.role] || 7;

  const rawItems = Array.isArray(req.body.items) ? req.body.items : [];
  if (!rawItems.length) throw httpError('At least one item is required');
  if (rawItems.length > 20) throw httpError('Too many item lines (max 20)');

  // Validate + normalize line items
  const lines = [];
  const seen = new Set();
  for (const it of rawItems) {
    const item_id = v.int(it.item_id, 'Item', { min: 1 });
    const quantity = v.int(it.quantity, 'Quantity', { min: 1, max: 1000 });
    if (seen.has(item_id)) throw httpError('Duplicate item in request');
    seen.add(item_id);
    lines.push({ item_id, quantity });
  }

  // Per-item rule checks (limits, availability, date overlap)
  for (const l of lines) {
    const [rows] = await pool.execute(
      'SELECT * FROM items WHERE id = ? AND is_active = 1', [l.item_id]);
    if (!rows.length) throw httpError(`Item #${l.item_id} not found`);
    const item = rows[0];
    if (l.quantity > item.max_qty_per_request) {
      throw httpError(`${item.name}: max ${item.max_qty_per_request} per request`);
    }
    const maxDays = Math.min(item.max_borrow_days || roleMax, roleMax);
    if (periodDays > maxDays) {
      throw httpError(`${item.name}: borrowing period is ${periodDays} days; maximum is ${maxDays} days for your role`);
    }
    await checkAvailability(pool, l.item_id, date_needed, return_date, l.quantity);
  }

  const requestId = await tx(async (conn) => {
    const [r] = await conn.execute(
      `INSERT INTO requests (user_id, purpose, subject, faculty_in_charge, date_needed, return_date, status)
       VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
      [user.id, purpose, subject || null, faculty_in_charge || null, date_needed, return_date]
    );
    const rid = r.insertId;
    for (const l of lines) {
      await conn.execute(
        'INSERT INTO request_items (request_id, item_id, quantity) VALUES (?, ?, ?)',
        [rid, l.item_id, l.quantity]
      );
    }
    await audit(conn, user.id, 'submitted', 'request', rid, { items: lines.length });
    // Notify all admins of the new pending request
    const [admins] = await conn.execute("SELECT id FROM users WHERE role = 'admin'");
    for (const a of admins) {
      await notify(conn, a.id, 'info',
        `New borrow request #${rid} from ${user.full_name} awaits review.`, rid);
    }
    return rid;
  });

  res.status(201).json({ id: requestId });
}));

// Shared request fetch with items
async function getRequestWithItems(conn, requestId, userId = null) {
  const c = conn || pool;
  const [rows] = await c.execute(
    `SELECT r.*, u.full_name AS borrower_name, u.school_id AS borrower_school_id, u.role AS borrower_role
     FROM requests r JOIN users u ON u.id = r.user_id WHERE r.id = ?`,
    [requestId]
  );
  if (!rows.length) throw httpError('Request not found', 404);
  const req0 = rows[0];
  const [items] = await c.execute(
    `SELECT ri.id AS request_item_id, ri.item_id, i.name AS item_name, i.description,
            c.name AS category, ri.quantity, ri.returned_good, ri.returned_damaged, ri.returned_lost,
            (${REMAINING_SQL}) AS remaining
     FROM request_items ri
     JOIN items i ON i.id = ri.item_id
     JOIN categories c ON c.id = i.category_id
     WHERE ri.request_id = ?`,
    [requestId]
  );
  return { ...req0, status: effectiveStatus(req0), items };
}

// GET /api/requests — borrower's own requests (?status= filter, ?history=1 for returned)
router.get('/requests', h(async (req, res) => {
  const user = req.session.user;
  const params = [user.id];
  let extra = '';
  if (req.query.status === 'overdue') {
    extra = `AND ${'(r.status = \'borrowed\' AND r.return_date < CURDATE())'}`;
  } else if (req.query.status && ['pending','approved','rejected','borrowed','returned','cancelled'].includes(req.query.status)) {
    extra = 'AND r.status = ?'; params.push(req.query.status);
  }
  if (req.query.history === '1') extra += " AND r.status IN ('returned','cancelled','rejected')";
  const [rows] = await pool.execute(
    `SELECT r.id, r.purpose, r.subject, r.faculty_in_charge, r.date_needed, r.return_date,
            r.status, r.rejection_reason, r.created_at,
            (SELECT COUNT(*) FROM request_items ri WHERE ri.request_id = r.id) AS item_count
     FROM requests r WHERE r.user_id = ? ${extra} ORDER BY r.created_at DESC`, params);
  res.json({ requests: rows.map(r => ({ ...r, status: effectiveStatus(r) })) });
}));

// GET /api/requests/:id — own request detail
router.get('/requests/:id', h(async (req, res) => {
  const request = await getRequestWithItems(pool, Number(req.params.id));
  if (request.user_id !== req.session.user.id) throw httpError('Forbidden', 403);
  res.json({ request });
}));

// POST /api/requests/:id/cancel — borrower cancels a pending request
router.post('/requests/:id/cancel', h(async (req, res) => {
  const rid = Number(req.params.id);
  await tx(async (conn) => {
    const [rows] = await conn.execute('SELECT * FROM requests WHERE id = ? FOR UPDATE', [rid]);
    if (!rows.length) throw httpError('Request not found', 404);
    const r = rows[0];
    if (r.user_id !== req.session.user.id) throw httpError('Forbidden', 403);
    if (r.status !== 'pending') throw httpError('Only pending requests can be cancelled');
    await conn.execute("UPDATE requests SET status = 'cancelled' WHERE id = ?", [rid]);
    await audit(conn, req.session.user.id, 'cancelled', 'request', rid);
    const [admins] = await conn.execute("SELECT id FROM users WHERE role = 'admin'");
    for (const a of admins) {
      await notify(conn, a.id, 'info', `Request #${rid} was cancelled by the borrower.`, rid);
    }
  });
  res.json({ ok: true });
}));

// ---------- notifications ----------
router.get('/notifications', h(async (req, res) => {
  await flagOverdue(); // keep overdue alerts fresh without waiting for the hourly job
  const [rows] = await pool.execute(
    `SELECT id, type, message, request_id, is_read, created_at
     FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50`,
    [req.session.user.id]
  );
  const [[{ unread }]] = await pool.execute(
    'SELECT COUNT(*) AS unread FROM notifications WHERE user_id = ? AND is_read = 0',
    [req.session.user.id]
  );
  res.json({ notifications: rows, unread });
}));

router.post('/notifications/read-all', h(async (req, res) => {
  await pool.execute('UPDATE notifications SET is_read = 1 WHERE user_id = ?', [req.session.user.id]);
  res.json({ ok: true });
}));

router.post('/notifications/:id/read', h(async (req, res) => {
  await pool.execute('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?',
    [Number(req.params.id), req.session.user.id]);
  res.json({ ok: true });
}));

module.exports = router;
