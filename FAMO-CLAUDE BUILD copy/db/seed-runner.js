// Seeds the famo_inventory database: schema -> catalog data -> users.
// Usage:  npm run seed   (requires .env with DB credentials, or docker-compose MySQL)
const fs = require('fs');
const path = require('path');
require('dotenv').config();
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');

// Display format used everywhere: "Last, First M."
function displayName(u) {
  const mid = u.middle_name ? ` ${u.middle_name.trim()[0].toUpperCase()}.` : '';
  return `${u.last_name}, ${u.first_name}${mid}`.trim();
}

const USERS = [
  // Default admin credentials (change after first login)
  { school_id: 'admin',     first_name: 'FMO',    last_name: 'Administrator', role: 'admin',   password: 'admin123' },
  { school_id: 'FAC-0001',  first_name: 'Maria',  middle_name: 'R', last_name: 'Santos', role: 'faculty', password: 'faculty123', department: 'Diploma in Information and Communication Technology' },
  { school_id: 'FAC-0002',  first_name: 'Jose',   last_name: 'Reyes',  role: 'faculty', password: 'faculty123', department: 'BS Electronics Engineering' },
  { school_id: '2023-1001', first_name: 'Juan',   middle_name: 'Miguel', last_name: 'Dela Cruz', role: 'student', password: 'student123', year_level: 4, department: 'BS Accountancy' },
  { school_id: '2023-1002', first_name: 'Ana',    last_name: 'Reyes',   role: 'student', password: 'student123', year_level: 3, department: 'BS Business Administration - HR Management' },
  { school_id: '2024-2045', first_name: 'Carlo',  last_name: 'Mendoza', role: 'student', password: 'student123', year_level: 2, department: 'BS Mechanical Engineering' },
];

async function main() {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    multipleStatements: true,
    allowPublicKeyRetrieval: true,
  });

  // Seed scripts rebuild demo data from scratch.
  await conn.query(`DROP DATABASE IF EXISTS \`${process.env.DB_NAME || 'famo_inventory'}\``);
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  await conn.query(schema);
  console.log('Schema applied.');

  const seed = fs.readFileSync(path.join(__dirname, 'seed.sql'), 'utf8');
  await conn.query(seed);
  console.log('Catalog seed applied.');

  const [deptRows] = await conn.execute('SELECT id, name FROM departments');
  const deptId = Object.fromEntries(deptRows.map(d => [d.name, d.id]));

  for (const u of USERS) {
    const hash = await bcrypt.hash(u.password, 10);
    const full_name = displayName(u);
    await conn.execute(
      `INSERT INTO users (school_id, full_name, last_name, first_name, middle_name,
                          year_level, department_id, role, password_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE full_name = VALUES(full_name),
         last_name = VALUES(last_name), first_name = VALUES(first_name),
         middle_name = VALUES(middle_name), year_level = VALUES(year_level),
         department_id = VALUES(department_id), role = VALUES(role)`,
      [u.school_id, full_name, u.last_name, u.first_name, u.middle_name || null,
       u.year_level || null, u.department ? deptId[u.department] || null : null,
       u.role, hash]
    );
  }
  console.log(`Seeded ${USERS.length} users.`);
  console.log('Default admin login -> school ID: admin / password: admin123');
  await conn.end();
}

main().catch((e) => {
  console.error('Seed failed:', e.message);
  process.exit(1);
});
