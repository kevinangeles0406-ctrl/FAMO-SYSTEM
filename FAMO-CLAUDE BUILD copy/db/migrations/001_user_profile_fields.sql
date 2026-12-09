-- ============================================================
-- Migration 001: split user names + year level + department
-- For existing databases. Safe to run once.
-- (db/schema.sql already reflects the final structure for fresh installs.)
-- ============================================================
USE famo_inventory;

-- 1) Departments / programs table
CREATE TABLE IF NOT EXISTS departments (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  name        VARCHAR(150) NOT NULL UNIQUE,
  college     VARCHAR(150) NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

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

-- 2) New user columns
ALTER TABLE users
  ADD COLUMN last_name     VARCHAR(100) NULL AFTER full_name,
  ADD COLUMN first_name    VARCHAR(100) NULL AFTER last_name,
  ADD COLUMN middle_name   VARCHAR(100) NULL AFTER first_name,
  ADD COLUMN year_level    TINYINT      NULL AFTER middle_name,
  ADD COLUMN department_id INT          NULL AFTER year_level,
  ADD CONSTRAINT fk_users_department FOREIGN KEY (department_id) REFERENCES departments(id);

-- 3) Split existing full_name where possible.
--    Heuristic: first token -> first_name, remainder -> last_name.
--    Single-token names fall back to last_name = full_name.
UPDATE users
SET first_name = TRIM(SUBSTRING_INDEX(full_name, ' ', 1)),
    last_name  = TRIM(SUBSTRING(full_name, LENGTH(TRIM(SUBSTRING_INDEX(full_name, ' ', 1))) + 2))
WHERE full_name LIKE '% %';

UPDATE users SET last_name = full_name, first_name = '' WHERE first_name IS NULL;

-- 4) Rebuild full_name in display format "Last, First M."
UPDATE users SET full_name = TRIM(CONCAT_WS(', ',
  NULLIF(last_name, ''),
  NULLIF(TRIM(CONCAT(
    COALESCE(first_name, ''),
    CASE WHEN middle_name IS NOT NULL AND TRIM(middle_name) <> ''
         THEN CONCAT(' ', UPPER(LEFT(TRIM(middle_name), 1)), '.')
         ELSE '' END)), '')));
