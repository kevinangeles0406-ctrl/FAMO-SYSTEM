-- ============================================================
-- FAMO Inventory & Borrowing Request System - Seed Data
-- Run via: npm run seed   (or import manually after schema.sql)
-- Users are seeded by db/seed-runner.js so passwords are hashed.
-- Columns per row: category, name, description, total_qty (= available_qty
-- at seed time), max_qty_per_request, max_borrow_days
-- ============================================================
USE famo_inventory;

-- TODO(FMO): confirm this list against the official PUP-MC catalog.
INSERT INTO departments (name, college) VALUES
  ('BS Accountancy',                              'College of Accountancy'),
  ('BS Business Administration - Financial Mgmt', 'College of Business'),
  ('BS Business Administration - HR Management',  'College of Business'),
  ('BS Entrepreneurship',                         'College of Business'),
  ('BS Secondary Education - English',            'College of Education'),
  ('BS Electronics Engineering',                  'College of Engineering'),
  ('BS Electrical Engineering',                   'College of Engineering'),
  ('BS Mechanical Engineering',                   'College of Engineering'),
  ('Diploma in Office Management Technology',     'College of Technology'),
  ('Diploma in Information and Communication Technology', 'College of Technology'),
  ('Diploma in Electrical Engineering Technology','College of Technology'),
  ('Diploma in Mechanical Engineering Technology','College of Technology')
ON DUPLICATE KEY UPDATE name = VALUES(name);

INSERT INTO categories (name, description) VALUES
  ('Audio-Visual Equipment', 'Projectors, screens, sound systems and presentation tools'),
  ('Furniture', 'Tables, chairs, podiums and other movable furniture'),
  ('IT Equipment', 'Computers, peripherals and networking devices'),
  ('Tools & Laboratory', 'Measuring tools, laboratory apparatus and work instruments'),
  ('Sports & Recreation', 'Athletic and recreational equipment for campus activities')
ON DUPLICATE KEY UPDATE name = VALUES(name);

INSERT INTO items
  (category_id, name, description, total_qty, available_qty, max_qty_per_request, max_borrow_days)
SELECT c.id, v.name, v.descr, v.qty, v.qty, v.maxq, v.maxd
FROM categories c
JOIN (
  SELECT 'Audio-Visual Equipment' AS cat, 'Projector' AS name, 'HDMI multimedia projector with screen' AS descr, 6 AS qty, 2 AS maxq, 3 AS maxd
  UNION ALL SELECT 'Audio-Visual Equipment', 'PA System', 'Portable public address system with 2 wireless mics', 4, 1, 3
  UNION ALL SELECT 'Audio-Visual Equipment', 'LED TV 55"', '55-inch LED display for events', 3, 1, 5
  UNION ALL SELECT 'Furniture', 'Folding Table 6ft', 'Heavy-duty folding table, 6 feet', 20, 5, 7
  UNION ALL SELECT 'Furniture', 'Folding Chair', 'Stackable folding chair', 60, 10, 7
  UNION ALL SELECT 'Furniture', 'Podium', 'Adjustable wooden podium', 2, 1, 7
  UNION ALL SELECT 'IT Equipment', 'Laptop (i5)', 'Institution-issued laptop for presentations and reports', 10, 2, 14
  UNION ALL SELECT 'IT Equipment', 'Wireless Microphone Set', '2-piece UHF wireless microphone set', 5, 2, 5
  UNION ALL SELECT 'IT Equipment', 'Portable WiFi Router', '4G LTE portable router for outdoor events', 6, 2, 7
  UNION ALL SELECT 'Tools & Laboratory', 'Digital Multimeter', 'Auto-ranging digital multimeter', 8, 2, 5
  UNION ALL SELECT 'Tools & Laboratory', 'Laser Distance Meter', 'Handheld laser distance measuring tool', 4, 1, 3
  UNION ALL SELECT 'Sports & Recreation', 'Badminton Set', 'Racket, net and shuttlecocks set', 10, 3, 5
  UNION ALL SELECT 'Sports & Recreation', 'Soccer Ball Size 5', 'Match-quality soccer ball', 12, 4, 5
) v ON v.cat = c.name
WHERE NOT EXISTS (
  SELECT 1 FROM items i WHERE i.name = v.name AND i.category_id = c.id
);
