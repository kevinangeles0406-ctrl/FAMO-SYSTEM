const express = require('express');
const PDFDocument = require('pdfkit');
const { pool, tx, ROLE_MAX_DAYS } = require('../db');
const { requireAuth, requireRole, isAdmin, v, h, httpError } = require('../middleware');
const { audit, notify, checkAvailability, effectiveStatus, OVERDUE_SQL, REMAINING_SQL } = require('../lib');

const router = express.Router();
router.use(requireAuth, requireRole('admin'));

// ============================================================
// DASHBOARD
// ============================================================
router.get('/dashboard', h(async (req, res) => {
  const one = async (sql, params = []) => {
    const [[r]] = await pool.execute(sql, params);
    return Object.values(r)[0];
  };
  const [byStatus] = await pool.execute(
    `SELECT status, COUNT(*) AS n FROM requests GROUP BY status`
  );
  const stats = {
    items: await one('SELECT COUNT(*) FROM items WHERE is_active = 1'),
    low_stock: await one('SELECT COUNT(*) FROM items WHERE is_active = 1 AND available_qty <= 2'),
    pending: await one("SELECT COUNT(*) FROM requests WHERE status = 'pending'"),
    borrowed: await one("SELECT COUNT(*) FROM requests WHERE status = 'borrowed'"),
    overdue: await one(`SELECT COUNT(*) FROM requests r WHERE ${OVERDUE_SQL}`),
    users: await one('SELECT COUNT(*) FROM users WHERE role != "admin"'),
  };
  const [recent] = await pool.execute(
    `SELECT r.id, r.status, r.date_needed, r.return_date, r.created_at, u.full_name AS borrower
     FROM requests r JOIN users u ON u.id = r.user_id ORDER BY r.created_at DESC LIMIT 8`
  );
  const [topItems] = await pool.execute(
    `SELECT i.name, SUM(ri.quantity) AS times_borrowed
     FROM request_items ri JOIN items i ON i.id = ri.item_id
     JOIN requests r ON r.id = ri.request_id
     WHERE r.status IN ('approved','borrowed','returned')
     GROUP BY i.id ORDER BY times_borrowed DESC LIMIT 5`
  );
  res.json({ stats, byStatus, recent: recent.map(r => ({ ...r, status: effectiveStatus(r) })), topItems });
}));

// ============================================================
// ITEMS CRUD
// ============================================================
router.get('/items', h(async (req, res) => {
  const [rows] = await pool.execute(
    `SELECT i.*, c.name AS category FROM items i JOIN categories c ON c.id = i.category_id
     ORDER BY c.name, i.name`);
  res.json({ items: rows });
}));

router.post('/items', h(async (req, res) => {
  const b = req.body;
  const category_id = v.int(b.category_id, 'Category', { min: 1 });
  const name = v.str(b.name, 'Item name', { max: 150 });
  const description = v.str(b.description, 'Description', { max: 500, required: false });
  const total_qty = v.int(b.total_qty, 'Total quantity', { min: 0, max: 100000 });
  const max_qty_per_request = v.int(b.max_qty_per_request, 'Max qty per request', { min: 1, max: 1000 });
  const max_borrow_days = v.int(b.max_borrow_days, 'Max borrow days', { min: 1, max: 365 });

  const [c] = await pool.execute('SELECT id FROM categories WHERE id = ?', [category_id]);
  if (!c.length) throw httpError('Category not found');

  const [r] = await pool.execute(
    `INSERT INTO items (category_id, name, description, total_qty, available_qty,
                        max_qty_per_request, max_borrow_days)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [category_id, name, description, total_qty, total_qty, max_qty_per_request, max_borrow_days]
  );
  await audit(pool, req.session.user.id, 'created', 'item', r.insertId, { name });
  res.status(201).json({ id: r.insertId });
}));

router.put('/items/:id', h(async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body;
  const [rows] = await pool.execute('SELECT * FROM items WHERE id = ?', [id]);
  if (!rows.length) throw httpError('Item not found', 404);
  const it = rows[0];

  const name = v.str(b.name ?? it.name, 'Item name', { max: 150 });
  const description = v.str(b.description ?? it.description, 'Description', { max: 500, required: false });
  const category_id = v.int(b.category_id ?? it.category_id, 'Category', { min: 1 });
  const max_qty_per_request = v.int(b.max_qty_per_request ?? it.max_qty_per_request, 'Max qty per request', { min: 1, max: 1000 });
  const max_borrow_days = v.int(b.max_borrow_days ?? it.max_borrow_days, 'Max borrow days', { min: 1, max: 365 });
  const is_active = b.is_active === undefined ? it.is_active : (b.is_active ? 1 : 0);

  // total_qty may only grow/shrink within physical reality:
  // committed = borrowed + under_repair + reserved must stay <= total.
  const committed = it.borrowed_qty + it.under_repair_qty + it.reserved_qty;
  let total_qty = it.total_qty;
  let available_qty = it.available_qty;
  if (b.total_qty !== undefined) {
    total_qty = v.int(b.total_qty, 'Total quantity', { min: committed, max: 100000 });
    // Adjust available by the same delta so the invariant holds.
    available_qty = it.available_qty + (total_qty - it.total_qty);
    if (available_qty < 0) throw httpError('Total quantity is too low for committed stock');
  }

  await pool.execute(
    `UPDATE items SET category_id=?, name=?, description=?, total_qty=?, available_qty=?,
       max_qty_per_request=?, max_borrow_days=?, is_active=? WHERE id=?`,
    [category_id, name, description, total_qty, available_qty, max_qty_per_request, max_borrow_days, is_active, id]
  );
  await audit(pool, req.session.user.id, 'updated', 'item', id, { name });
  res.json({ ok: true });
}));

// Manual stock adjustment (admin correction): delta applied to available/total.
router.post('/items/:id/adjust', h(async (req, res) => {
  const id = Number(req.params.id);
  const delta = v.int(req.body.delta, 'Adjustment', { min: -100000, max: 100000 });
  const reason = v.str(req.body.reason, 'Reason', { max: 255 });
  if (delta === 0) throw httpError('Adjustment cannot be zero');
  await tx(async (conn) => {
    const [rows] = await conn.execute('SELECT * FROM items WHERE id = ? FOR UPDATE', [id]);
    if (!rows.length) throw httpError('Item not found', 404);
    const it = rows[0];
    const newAvail = it.available_qty + delta;
    const newTotal = it.total_qty + delta;
    if (newAvail < 0 || newTotal < it.borrowed_qty + it.under_repair_qty + it.reserved_qty) {
      throw httpError('Adjustment would make stock negative or break committed quantities');
    }
    await conn.execute(
      'UPDATE items SET total_qty = ?, available_qty = ? WHERE id = ?',
      [newTotal, newAvail, id]
    );
    await audit(conn, req.session.user.id, 'stock_adjusted', 'item', id, { delta, reason });
  });
  res.json({ ok: true });
}));

// ---------- categories ----------
router.get('/categories', h(async (req, res) => {
  const [rows] = await pool.execute('SELECT * FROM categories ORDER BY name');
  res.json({ categories: rows });
}));

router.post('/categories', h(async (req, res) => {
  const name = v.str(req.body.name, 'Category name', { max: 100 });
  const description = v.str(req.body.description, 'Description', { max: 255, required: false });
  const [r] = await pool.execute('INSERT INTO categories (name, description) VALUES (?, ?)', [name, description]);
  res.status(201).json({ id: r.insertId });
}));

router.put('/categories/:id', h(async (req, res) => {
  const id = Number(req.params.id);
  const name = v.str(req.body.name, 'Category name', { max: 100 });
  const description = v.str(req.body.description, 'Description', { max: 255, required: false });
  const [r] = await pool.execute('UPDATE categories SET name = ?, description = ? WHERE id = ?', [name, description, id]);
  if (!r.affectedRows) throw httpError('Category not found', 404);
  res.json({ ok: true });
}));

router.delete('/categories/:id', h(async (req, res) => {
  const id = Number(req.params.id);
  const [[{ n }]] = await pool.execute('SELECT COUNT(*) AS n FROM items WHERE category_id = ?', [id]);
  if (n > 0) throw httpError('Cannot delete a category that still has items', 409);
  await pool.execute('DELETE FROM categories WHERE id = ?', [id]);
  res.json({ ok: true });
}));

// ============================================================
// REQUEST REVIEW
// ============================================================
async function getAdminRequest(conn, rid) {
  const c = conn || pool;
  const [rows] = await c.execute(
    `SELECT r.*, u.full_name AS borrower_name, u.school_id AS borrower_school_id, u.role AS borrower_role
     FROM requests r JOIN users u ON u.id = r.user_id WHERE r.id = ?`, [rid]);
  if (!rows.length) throw httpError('Request not found', 404);
  const [items] = await c.execute(
    `SELECT ri.id AS request_item_id, ri.item_id, i.name AS item_name, c.name AS category,
            ri.quantity, ri.returned_good, ri.returned_damaged, ri.returned_lost,
            (${REMAINING_SQL}) AS remaining
     FROM request_items ri JOIN items i ON i.id = ri.item_id
     JOIN categories c ON c.id = i.category_id WHERE ri.request_id = ?`, [rid]);
  return { ...rows[0], status: effectiveStatus(rows[0]), items };
}

router.get('/requests', h(async (req, res) => {
  const params = [];
  let where = '';
  if (req.query.status === 'overdue') {
    where = `WHERE ${OVERDUE_SQL}`;
  } else if (req.query.status) {
    where = 'WHERE r.status = ?'; params.push(req.query.status);
  }
  const [rows] = await pool.execute(
    `SELECT r.id, r.purpose, r.subject, r.faculty_in_charge, r.date_needed, r.return_date,
            r.status, r.rejection_reason, r.created_at, r.reviewed_at,
            u.full_name AS borrower_name, u.school_id AS borrower_school_id, u.role AS borrower_role,
            (SELECT COUNT(*) FROM request_items ri WHERE ri.request_id = r.id) AS item_count
     FROM requests r JOIN users u ON u.id = r.user_id ${where}
     ORDER BY FIELD(r.status,'pending','approved','borrowed','returned','rejected','cancelled'), r.created_at DESC`,
    params);
  res.json({ requests: rows.map(r => ({ ...r, status: effectiveStatus(r) })) });
}));

router.get('/requests/:id', h(async (req, res) => {
  res.json({ request: await getAdminRequest(pool, Number(req.params.id)) });
}));

// POST /api/admin/requests/:id/approve
router.post('/requests/:id/approve', h(async (req, res) => {
  const rid = Number(req.params.id);
  await tx(async (conn) => {
    const [rows] = await conn.execute('SELECT * FROM requests WHERE id = ? FOR UPDATE', [rid]);
    if (!rows.length) throw httpError('Request not found', 404);
    const r = rows[0];
    if (r.status !== 'pending') throw httpError(`Request is ${r.status}, not pending`);

    const [items] = await conn.execute(
      'SELECT * FROM request_items WHERE request_id = ?', [rid]);
    // Re-validate availability at approval time (stock may have changed)
    for (const ri of items) {
      await checkAvailability(conn, ri.item_id, r.date_needed, r.return_date, ri.quantity, rid);
      await conn.execute(
        'UPDATE items SET reserved_qty = reserved_qty + ?, available_qty = available_qty - ? WHERE id = ?',
        [ri.quantity, ri.quantity, ri.item_id]
      );
    }
    await conn.execute(
      `UPDATE requests SET status = 'approved', reviewed_by = ?, reviewed_at = NOW() WHERE id = ?`,
      [req.session.user.id, rid]
    );
    await audit(conn, req.session.user.id, 'approved', 'request', rid);
    await notify(conn, r.user_id, 'approved',
      `Your borrow request #${rid} was approved. Please claim the items at the FMO.`, rid);
  });
  res.json({ ok: true });
}));

// POST /api/admin/requests/:id/reject  { reason } — reason REQUIRED
router.post('/requests/:id/reject', h(async (req, res) => {
  const rid = Number(req.params.id);
  const reason = v.str(req.body.reason, 'Rejection reason', { max: 500 });
  await tx(async (conn) => {
    const [rows] = await conn.execute('SELECT * FROM requests WHERE id = ? FOR UPDATE', [rid]);
    if (!rows.length) throw httpError('Request not found', 404);
    const r = rows[0];
    if (r.status !== 'pending') throw httpError(`Request is ${r.status}, not pending`);
    await conn.execute(
      `UPDATE requests SET status = 'rejected', rejection_reason = ?, reviewed_by = ?, reviewed_at = NOW() WHERE id = ?`,
      [reason, req.session.user.id, rid]
    );
    await audit(conn, req.session.user.id, 'rejected', 'request', rid, { reason });
    await notify(conn, r.user_id, 'rejected',
      `Your borrow request #${rid} was rejected: ${reason}`, rid);
  });
  res.json({ ok: true });
}));

// POST /api/admin/requests/:id/release — approved -> borrowed
router.post('/requests/:id/release', h(async (req, res) => {
  const rid = Number(req.params.id);
  const notes = v.str(req.body.notes, 'Notes', { max: 500, required: false });
  await tx(async (conn) => {
    const [rows] = await conn.execute('SELECT * FROM requests WHERE id = ? FOR UPDATE', [rid]);
    if (!rows.length) throw httpError('Request not found', 404);
    const r = rows[0];
    if (r.status !== 'approved') throw httpError('Only approved requests can be released');

    const [items] = await conn.execute(
      'SELECT * FROM request_items WHERE request_id = ?', [rid]);
    const [rel] = await conn.execute(
      'INSERT INTO releases (request_id, admin_id, notes) VALUES (?, ?, ?)',
      [rid, req.session.user.id, notes]);
    for (const ri of items) {
      // remaining should equal full quantity for a fresh release; release what's outstanding
      const remaining = ri.quantity - ri.returned_good - ri.returned_damaged - ri.returned_lost;
      await conn.execute(
        'INSERT INTO release_items (release_id, request_item_id, quantity) VALUES (?, ?, ?)',
        [rel.insertId, ri.id, remaining]);
      await conn.execute(
        'UPDATE items SET reserved_qty = reserved_qty - ?, borrowed_qty = borrowed_qty + ? WHERE id = ?',
        [remaining, remaining, ri.item_id]);
    }
    await conn.execute("UPDATE requests SET status = 'borrowed' WHERE id = ?", [rid]);
    await audit(conn, req.session.user.id, 'released', 'request', rid, { release_id: rel.insertId });
    await notify(conn, r.user_id, 'released',
      `Items for request #${rid} have been released to you. Return them by ${r.return_date}.`, rid);
  });
  res.json({ ok: true });
}));

// POST /api/admin/requests/:id/return  { items: [{request_item_id, good, damaged, lost}], notes }
router.post('/requests/:id/return', h(async (req, res) => {
  const rid = Number(req.params.id);
  const notes = v.str(req.body.notes, 'Notes', { max: 500, required: false });
  const rawLines = Array.isArray(req.body.items) ? req.body.items : [];
  if (!rawLines.length) throw httpError('At least one returned item line is required');

  // Normalize + validate lines
  const lines = [];
  for (const l of rawLines) {
    const request_item_id = v.int(l.request_item_id, 'Request item', { min: 1 });
    const good = v.int(l.good ?? 0, 'Good qty', { min: 0, max: 10000 });
    const damaged = v.int(l.damaged ?? 0, 'Damaged qty', { min: 0, max: 10000 });
    const lost = v.int(l.lost ?? 0, 'Lost qty', { min: 0, max: 10000 });
    if (good + damaged + lost > 0) lines.push({ request_item_id, good, damaged, lost });
  }
  if (!lines.length) throw httpError('Nothing was returned');

  await tx(async (conn) => {
    const [rows] = await conn.execute('SELECT * FROM requests WHERE id = ? FOR UPDATE', [rid]);
    if (!rows.length) throw httpError('Request not found', 404);
    const r = rows[0];
    if (r.status !== 'borrowed') throw httpError('Only borrowed requests can receive returns');

    const [reqItems] = await conn.execute(
      'SELECT * FROM request_items WHERE request_id = ?', [rid]);
    const byId = new Map(reqItems.map(x => [x.id, x]));

    const [ret] = await conn.execute(
      'INSERT INTO return_records (request_id, admin_id, notes) VALUES (?, ?, ?)',
      [rid, req.session.user.id, notes]);

    let allDone = true;
    for (const l of lines) {
      const ri = byId.get(l.request_item_id);
      if (!ri) throw httpError(`Request item #${l.request_item_id} does not belong to this request`);
      const remaining = ri.quantity - ri.returned_good - ri.returned_damaged - ri.returned_lost;
      if (l.good + l.damaged + l.lost > remaining) {
        throw httpError(`Cannot return more than the ${remaining} outstanding unit(s) for ${ri.item_id}`);
      }
      // Insert one return_items row per non-zero condition
      for (const [cond, qty] of [['good', l.good], ['damaged', l.damaged], ['lost', l.lost]]) {
        if (qty > 0) {
          await conn.execute(
            'INSERT INTO return_items (return_id, request_item_id, quantity, item_condition) VALUES (?, ?, ?, ?)',
            [ret.insertId, ri.id, qty, cond]);
        }
      }
      await conn.execute(
        `UPDATE request_items SET returned_good = returned_good + ?,
           returned_damaged = returned_damaged + ?, returned_lost = returned_lost + ?
         WHERE id = ?`,
        [l.good, l.damaged, l.lost, ri.id]);

      // ---- stock effects (single transaction = never out of sync) ----
      const totalBack = l.good + l.damaged + l.lost;
      if (l.lost > 0) {
        // Lost units are deducted from total stock (and from borrowed).
        await conn.execute(
          `UPDATE items SET borrowed_qty = borrowed_qty - ?,
             total_qty = total_qty - ?, lost_qty = lost_qty + ? WHERE id = ?`,
          [l.lost, l.lost, l.lost, ri.item_id]);
      }
      const nonLost = totalBack - l.lost;
      if (nonLost > 0) {
        await conn.execute(
          `UPDATE items SET borrowed_qty = borrowed_qty - ?,
             available_qty = available_qty + ?, under_repair_qty = under_repair_qty + ? WHERE id = ?`,
          [nonLost, l.good, l.damaged, ri.item_id]);
      }
      if (remaining - totalBack > 0) allDone = false;
    }
    // Items not mentioned in this return are still outstanding.
    for (const ri of reqItems) {
      const remaining = ri.quantity - ri.returned_good - ri.returned_damaged - ri.returned_lost
        - lines.filter(l => l.request_item_id === ri.id)
               .reduce((s, l) => s + l.good + l.damaged + l.lost, 0);
      if (remaining > 0) allDone = false;
    }
    if (allDone) {
      await conn.execute("UPDATE requests SET status = 'returned' WHERE id = ?", [rid]);
    }
    await audit(conn, req.session.user.id, 'returned', 'request', rid,
      { return_id: ret.insertId, complete: allDone });
    await notify(conn, r.user_id, 'returned',
      allDone
        ? `Request #${rid} has been fully returned. Thank you!`
        : `Partial return recorded for request #${rid}. ${'Items still outstanding.'}`, rid);
  });
  res.json({ ok: true });
}));

// Reopen a fully returned request is NOT supported; admin can adjust stock manually.

// ============================================================
// USERS
// ============================================================
router.get('/users', h(async (req, res) => {
  const [rows] = await pool.execute(
    `SELECT u.id, u.school_id, u.full_name, u.role, u.email, u.is_blocked, u.created_at,
            u.year_level, d.name AS department,
       (SELECT COUNT(*) FROM requests r WHERE r.user_id = u.id) AS request_count,
       (SELECT COUNT(*) FROM requests r WHERE r.user_id = u.id AND r.status = 'borrowed'
          AND r.return_date < CURDATE()) AS overdue_count
     FROM users u LEFT JOIN departments d ON d.id = u.department_id
     WHERE u.role != 'admin' ORDER BY u.created_at DESC`);
  res.json({ users: rows });
}));

router.post('/users/:id/block', h(async (req, res) => {
  const id = Number(req.params.id);
  const blocked = v.int(req.body.blocked ?? 1, 'Blocked flag', { min: 0, max: 1 });
  const [r] = await pool.execute('UPDATE users SET is_blocked = ? WHERE id = ? AND role != "admin"', [blocked, id]);
  if (!r.affectedRows) throw httpError('User not found', 404);
  await audit(pool, req.session.user.id, blocked ? 'blocked' : 'unblocked', 'user', id);
  res.json({ ok: true });
}));

// ============================================================
// REPORTS  (CSV + PDF)
// ============================================================
const REPORTS = {
  borrows: {
    title: 'Borrowing Requests Report',
    sql: `SELECT r.id, u.school_id, u.full_name, u.role, r.purpose, r.subject, r.faculty_in_charge,
             r.date_needed, r.return_date, r.status, r.rejection_reason, r.created_at
          FROM requests r JOIN users u ON u.id = r.user_id ORDER BY r.created_at DESC`,
    headers: ['ID','School ID','Borrower','Role','Purpose','Subject','Faculty in charge',
              'Date needed','Return date','Status','Rejection reason','Created'],
  },
  items: {
    title: 'Inventory Stock Report',
    sql: `SELECT i.name, c.name AS category, i.total_qty, i.available_qty, i.reserved_qty,
             i.borrowed_qty, i.under_repair_qty, i.lost_qty, i.max_qty_per_request, i.max_borrow_days
          FROM items i JOIN categories c ON c.id = i.category_id ORDER BY c.name, i.name`,
    headers: ['Item','Category','Total','Available','Reserved','Borrowed','Under repair','Lost',
              'Max qty/request','Max days'],
  },
  users: {
    title: 'User Accounts Report',
    sql: `SELECT u.school_id, u.full_name, u.role, d.name AS department, u.year_level,
                 u.email, u.is_blocked, u.created_at
          FROM users u LEFT JOIN departments d ON d.id = u.department_id
          ORDER BY u.role, u.school_id`,
    headers: ['School ID','Full name','Role','Department','Year level','Email','Blocked','Created'],
  },
};

function csvEscape(x) {
  const s = x === null || x === undefined ? '' : String(x);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

router.get('/reports', h(async (req, res) => {
  const report = REPORTS[req.query.type];
  if (!report) throw httpError('Unknown report type');
  const format = req.query.format === 'pdf' ? 'pdf' : 'csv';
  const [rows] = await pool.query(report.sql);

  if (format === 'csv') {
    const csv = [report.headers.join(',')]
      .concat(rows.map(r => report.headers.map((_, i) => csvEscape(Object.values(r)[i])).join(',')))
      .join('\n');
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${req.query.type}-report.csv"`);
    return res.send(csv);
  }

  // ---- PDF via pdfkit ----
  const doc = new PDFDocument({ margin: 40, size: 'A4', layout: 'landscape' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${req.query.type}-report.pdf"`);
  doc.pipe(res);
  doc.fontSize(16).fillColor('#7a0000').text('PUP Maragondon FMO', { align: 'center' });
  doc.fontSize(12).fillColor('#1d1a1a').text(report.title, { align: 'center' });
  doc.fontSize(8).fillColor('#6a6361')
     .text(`Generated: ${new Date().toLocaleString()}   |   ${rows.length} record(s)`, { align: 'center' });
  doc.moveDown(1);

  const cols = report.headers.length;
  const colW = (doc.page.width - 80 - 40) / cols;
  let y = doc.y;
  const drawRow = (vals, bold = false) => {
    if (y > doc.page.height - 60) { doc.addPage(); y = 40; }
    let x = 40;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 8 : 7);
    vals.forEach((val, i) => {
      doc.text(String(val ?? '').slice(0, 40), x, y, { width: colW - 4, lineBreak: false });
      x += colW;
    });
    y += bold ? 16 : 13;
    doc.moveTo(40, y - 3).lineTo(doc.page.width - 40, y - 3).strokeColor('#e4ddd8').lineWidth(0.5).stroke();
  };
  drawRow(report.headers, true);
  for (const r of rows) drawRow(Object.values(r));
  doc.end();
}));

module.exports = router;
