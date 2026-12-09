-- ============================================================
-- Migration 002: update College of Technology program names
-- Adds the Diploma in Mechanical Engineering Technology offering
-- and spells out the ICT program name in full.
-- Safe to run on existing databases.
-- ============================================================
USE famo_inventory;

INSERT INTO departments (name, college) VALUES
  ('Diploma in Mechanical Engineering Technology', 'College of Technology')
ON DUPLICATE KEY UPDATE college = VALUES(college);

UPDATE departments
SET name = 'Diploma in Information and Communication Technology'
WHERE name = 'Diploma in Information Communication Tech';
