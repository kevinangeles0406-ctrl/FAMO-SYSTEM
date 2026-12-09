const express = require('express');
const bcrypt = require('bcryptjs');
const { pool } = require('../db');
const { v, h, requireAuth } = require('../middleware');

const router = express.Router();

// Display format used for full_name everywhere: "Last, First M."
function displayName({ last_name, first_name, middle_name }) {
  const mid = middle_name ? ` ${middle_name.trim()[0].toUpperCase()}.` : '';
  return `${last_name}, ${first_name}${mid}`;
}

// GET /api/departments — public list for the registration dropdown
router.get('/departments', h(async (req, res) => {
  const [rows] = await pool.execute('SELECT id, name, college FROM departments ORDER BY name');
  res.json({ departments: rows });
}));

// POST /api/register  { school_id, password, confirm_password, role,
//                       last_name, first_name, middle_name?, department_id, year_level? }
// Returns 400 { error, fields: { fieldName: message } } on validation failure
// so the form can show per-field errors and keep the entered values.
router.post('/register', h(async (req, res) => {
  const b = req.body;
  const fields = {};
  const field = (key, fn) => { try { return fn(); } catch (e) { fields[key] = e.message; return undefined; } };

  const idLabel = b.role === 'faculty' ? 'Faculty ID' : 'Student ID';
  const school_id   = field('school_id',   () => v.str(b.school_id, idLabel, { max: 30 }));
  const role        = field('role',        () => v.oneOf(b.role, 'Role', ['faculty', 'student']));
  const last_name   = field('last_name',   () => v.name(b.last_name, 'Last name'));
  const first_name  = field('first_name',  () => v.name(b.first_name, 'First name'));
  const middle_name = field('middle_name', () => v.name(b.middle_name, 'Middle name', { required: false }));
  const department_id = field('department_id', () => v.int(b.department_id, 'Department', { min: 1 }));
  const password    = field('password',    () => v.str(b.password, 'Password', { min: 6, max: 100 }));
  const confirm     = field('confirm_password', () => v.str(b.confirm_password, 'Confirm password', { max: 100 }));

  // Year level: required whole number 1-6 for students; ignored for faculty.
  let year_level = null;
  if (role === 'student') {
    year_level = field('year_level', () => {
      const n = v.int(b.year_level, 'Year level', { min: 1, max: 6 });
      return n;
    });
  }

  if (password && confirm && password !== confirm) {
    fields.confirm_password = 'Passwords do not match';
  }
  if (department_id) {
    const [d] = await pool.execute('SELECT id FROM departments WHERE id = ?', [department_id]);
    if (!d.length) fields.department_id = 'Please select your department';
  } else if (role) {
    fields.department_id = 'Please select your department';
  }
  if (school_id) {
    const [dup] = await pool.execute('SELECT id FROM users WHERE school_id = ?', [school_id]);
    if (dup.length) fields.school_id = `${idLabel} already registered`;
  }

  if (Object.keys(fields).length) {
    return res.status(400).json({
      error: 'Please fix the highlighted fields.',
      fields,
    });
  }

  const password_hash = await bcrypt.hash(password, 10);
  const full_name = displayName({ last_name, first_name, middle_name });
  const [r] = await pool.execute(
    `INSERT INTO users (school_id, full_name, last_name, first_name, middle_name,
                        year_level, department_id, role, password_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [school_id, full_name, last_name, first_name, middle_name || null,
     year_level, department_id, role, password_hash]
  );
  const user = { id: r.insertId, school_id, full_name, role, is_blocked: 0 };
  req.session.user = user;
  res.status(201).json({ user });
}));

// POST /api/login  { school_id, password }
router.post('/login', h(async (req, res) => {
  const school_id = v.str(req.body.school_id, 'School ID', { max: 30 });
  const password = v.str(req.body.password, 'Password', { max: 100 });

  const [rows] = await pool.execute('SELECT * FROM users WHERE school_id = ?', [school_id]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    throw Object.assign(new Error('Invalid school ID or password'), { statusCode: 401 });
  }
  if (user.is_blocked) {
    throw Object.assign(new Error('This account has been blocked by the FMO. Please visit the office.'), { statusCode: 403 });
  }
  req.session.user = {
    id: user.id, school_id: user.school_id, full_name: user.full_name,
    role: user.role, is_blocked: user.is_blocked,
  };
  res.json({ user: req.session.user });
}));

// POST /api/logout
router.post('/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

// GET /api/me
router.get('/me', requireAuth, (req, res) => res.json({ user: req.session.user }));

module.exports = router;
