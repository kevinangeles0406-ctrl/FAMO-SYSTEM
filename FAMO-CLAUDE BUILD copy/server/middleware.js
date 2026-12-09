// Auth + RBAC middleware. Every API route is protected.
function requireAuth(req, res, next) {
  if (!req.session.user) return res.status(401).json({ error: 'Not logged in' });
  next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.session.user) return res.status(401).json({ error: 'Not logged in' });
    if (!roles.includes(req.session.user.role)) {
      return res.status(403).json({ error: 'Forbidden: insufficient role' });
    }
    next();
  };
}

const isBorrower = (u) => u && (u.role === 'faculty' || u.role === 'student');
const isAdmin = (u) => u && u.role === 'admin';

// Simple input validation helpers
const v = {
  str: (x, name, { min = 1, max = 255, required = true } = {}) => {
    if (x === undefined || x === null || String(x).trim() === '') {
      if (required) throw new Error(`${name} is required`);
      return null;
    }
    const s = String(x).trim();
    if (s.length < min) throw new Error(`${name} must be at least ${min} characters`);
    if (s.length > max) throw new Error(`${name} must be at most ${max} characters`);
    return s;
  },
  int: (x, name, { min = 0, max = 100000, required = true } = {}) => {
    const n = Number(x);
    if (!Number.isInteger(n)) {
      if (!required && (x === undefined || x === null || x === '')) return null;
      throw new Error(`${name} must be a whole number`);
    }
    if (n < min || n > max) throw new Error(`${name} must be between ${min} and ${max}`);
    return n;
  },
  date: (x, name) => {
    const s = v.str(x, name, { max: 10 });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error(`${name} must be YYYY-MM-DD`);
    const d = new Date(s + 'T00:00:00Z');
    if (isNaN(d) || d.toISOString().slice(0, 10) !== s) throw new Error(`${name} is not a valid date`);
    return s;
  },
  // Person name: letters (any script), spaces, hyphens, apostrophes, periods.
  // Numbers and symbols are rejected.
  name: (x, name, { required = true, max = 100 } = {}) => {
    const s = v.str(x, name, { max, required });
    if (s === null) return null;
    if (!/^[\p{L} .''-]+$/u.test(s)) {
      throw new Error(`${name} may only contain letters, spaces, hyphens, apostrophes, and periods`);
    }
    return s;
  },
  oneOf: (x, name, allowed) => {
    if (!allowed.includes(x)) throw new Error(`${name} must be one of: ${allowed.join(', ')}`);
    return x;
  },
};

// Wrap an async route so thrown validation errors become 400s.
function h(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch((err) => {
    if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  });
}

const httpError = (msg, statusCode = 400) => Object.assign(new Error(msg), { statusCode });

module.exports = { requireAuth, requireRole, isBorrower, isAdmin, v, h, httpError };
