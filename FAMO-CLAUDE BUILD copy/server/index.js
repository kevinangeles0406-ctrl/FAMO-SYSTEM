require('dotenv').config();
const path = require('path');
const express = require('express');
const session = require('express-session');
const { flagOverdue } = require('./lib');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '1mb' }));
app.use(session({
  secret: process.env.SESSION_SECRET || 'dev-secret-change-me',
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, maxAge: 1000 * 60 * 60 * 8 }, // 8 hours
}));

// API routes
app.use('/api/auth', require('./routes/auth'));
app.use('/api', require('./routes/borrower'));
app.use('/api/admin', require('./routes/admin'));

// Serve the SPA
app.use(express.static(path.join(__dirname, '..', 'public')));
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Not found' });
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// Global error handler (validation errors thrown via httpError)
app.use((err, req, res, next) => {
  if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
  console.error(err);
  res.status(500).json({ error: 'Server error' });
});

// Overdue sweep: at startup and every hour
flagOverdue().catch(e => console.error('overdue sweep failed:', e.message));
setInterval(() => flagOverdue().catch(e => console.error('overdue sweep failed:', e.message)), 3600 * 1000);

app.listen(PORT, () => {
  console.log(`FAMO Inventory & Borrowing System running at http://localhost:${PORT}`);
});
