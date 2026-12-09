-- ============================================================
-- FAMO Inventory & Borrowing Request System - MySQL Schema
-- PUP Maragondon Facility Management Office
-- ============================================================

CREATE DATABASE IF NOT EXISTS famo_inventory
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE famo_inventory;

-- ------------------------------------------------------------
-- Academic departments / programs (PUP Maragondon offerings)
-- TODO(FMO): confirm this list against the official PUP-MC catalog.
-- ------------------------------------------------------------
CREATE TABLE departments (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  name        VARCHAR(150) NOT NULL UNIQUE,
  college     VARCHAR(150) NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ------------------------------------------------------------
-- Users & roles
-- role: 'admin' | 'faculty' | 'student'
-- Borrowers are users with role 'faculty' or 'student'.
-- full_name keeps the display format "Last, First M." for
-- backward compatibility; first/last/middle_name are canonical.
-- ------------------------------------------------------------
CREATE TABLE users (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  school_id     VARCHAR(30)  NOT NULL UNIQUE,
  full_name     VARCHAR(150) NOT NULL,
  last_name     VARCHAR(100) NULL,
  first_name    VARCHAR(100) NULL,
  middle_name   VARCHAR(100) NULL,
  year_level    TINYINT      NULL,
  department_id INT          NULL,
  role          ENUM('admin','faculty','student') NOT NULL DEFAULT 'student',
  password_hash VARCHAR(255) NOT NULL,
  email         VARCHAR(150) NULL,
  is_blocked    TINYINT(1)   NOT NULL DEFAULT 0,
  created_at    TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_users_department FOREIGN KEY (department_id) REFERENCES departments(id)
);

-- ------------------------------------------------------------
-- Item categories
-- ------------------------------------------------------------
CREATE TABLE categories (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  name        VARCHAR(100) NOT NULL UNIQUE,
  description VARCHAR(255) NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ------------------------------------------------------------
-- Inventory items
-- Stock columns are maintained inside DB transactions:
--   available_qty = total_qty - borrowed_qty - under_repair_qty - reserved_qty
--   lost_qty is a historical counter; when an item is lost,
--   total_qty AND borrowed_qty are both decremented.
-- ------------------------------------------------------------
CREATE TABLE items (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  category_id      INT NOT NULL,
  name             VARCHAR(150) NOT NULL,
  description      VARCHAR(500) NULL,
  total_qty        INT NOT NULL DEFAULT 0,
  available_qty    INT NOT NULL DEFAULT 0,
  reserved_qty     INT NOT NULL DEFAULT 0,
  borrowed_qty     INT NOT NULL DEFAULT 0,
  under_repair_qty INT NOT NULL DEFAULT 0,
  lost_qty         INT NOT NULL DEFAULT 0,
  max_qty_per_request INT NOT NULL DEFAULT 5,
  max_borrow_days     INT NOT NULL DEFAULT 7,
  is_active       TINYINT(1) NOT NULL DEFAULT 1,
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_items_category FOREIGN KEY (category_id) REFERENCES categories(id),
  CONSTRAINT chk_item_qty CHECK (total_qty >= 0 AND available_qty >= 0 AND reserved_qty >= 0
    AND borrowed_qty >= 0 AND under_repair_qty >= 0 AND lost_qty >= 0)
);

-- ------------------------------------------------------------
-- Borrow requests
-- status lifecycle:
--   pending -> approved -> borrowed -> returned
--              \-> rejected         \-> overdue (computed on query)
--              \-> cancelled (borrower, pending only)
-- ------------------------------------------------------------
CREATE TABLE requests (
  id                INT AUTO_INCREMENT PRIMARY KEY,
  user_id           INT NOT NULL,
  purpose           VARCHAR(500) NOT NULL,
  subject           VARCHAR(150) NULL,
  faculty_in_charge VARCHAR(150) NULL,
  date_needed       DATE NOT NULL,
  return_date       DATE NOT NULL,
  status            ENUM('pending','approved','rejected','borrowed','returned','cancelled')
                    NOT NULL DEFAULT 'pending',
  rejection_reason  VARCHAR(500) NULL,
  reviewed_by       INT NULL,
  reviewed_at       TIMESTAMP NULL,
  created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_requests_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_requests_reviewer FOREIGN KEY (reviewed_by) REFERENCES users(id),
  CONSTRAINT chk_request_dates CHECK (return_date >= date_needed)
);

CREATE TABLE request_items (
  id                INT AUTO_INCREMENT PRIMARY KEY,
  request_id        INT NOT NULL,
  item_id           INT NOT NULL,
  quantity          INT NOT NULL,
  returned_good     INT NOT NULL DEFAULT 0,
  returned_damaged  INT NOT NULL DEFAULT 0,
  returned_lost     INT NOT NULL DEFAULT 0,
  CONSTRAINT fk_ri_request FOREIGN KEY (request_id) REFERENCES requests(id) ON DELETE CASCADE,
  CONSTRAINT fk_ri_item FOREIGN KEY (item_id) REFERENCES items(id),
  CONSTRAINT chk_ri_qty CHECK (quantity > 0 AND returned_good >= 0 AND returned_damaged >= 0
    AND returned_lost >= 0
    AND returned_good + returned_damaged + returned_lost <= quantity)
);

-- ------------------------------------------------------------
-- Item releases (admin hands items to borrower)
-- ------------------------------------------------------------
CREATE TABLE releases (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  request_id  INT NOT NULL,
  admin_id    INT NOT NULL,
  released_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  notes       VARCHAR(500) NULL,
  CONSTRAINT fk_rel_request FOREIGN KEY (request_id) REFERENCES requests(id),
  CONSTRAINT fk_rel_admin FOREIGN KEY (admin_id) REFERENCES users(id)
);

CREATE TABLE release_items (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  release_id      INT NOT NULL,
  request_item_id INT NOT NULL,
  quantity        INT NOT NULL,
  CONSTRAINT fk_reli_release FOREIGN KEY (release_id) REFERENCES releases(id) ON DELETE CASCADE,
  CONSTRAINT fk_reli_ri FOREIGN KEY (request_item_id) REFERENCES request_items(id)
);

-- ------------------------------------------------------------
-- Returns (admin receives items back)
-- condition per item: 'good' | 'damaged' | 'lost'
-- ------------------------------------------------------------
CREATE TABLE return_records (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  request_id  INT NOT NULL,
  admin_id    INT NOT NULL,
  returned_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  notes       VARCHAR(500) NULL,
  CONSTRAINT fk_ret_request FOREIGN KEY (request_id) REFERENCES requests(id),
  CONSTRAINT fk_ret_admin FOREIGN KEY (admin_id) REFERENCES users(id)
);

CREATE TABLE return_items (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  return_id       INT NOT NULL,
  request_item_id INT NOT NULL,
  quantity        INT NOT NULL,
  item_condition ENUM('good','damaged','lost') NOT NULL,
  notes           VARCHAR(255) NULL,
  CONSTRAINT fk_reti_return FOREIGN KEY (return_id) REFERENCES return_records(id) ON DELETE CASCADE,
  CONSTRAINT fk_reti_ri FOREIGN KEY (request_item_id) REFERENCES request_items(id)
);

-- ------------------------------------------------------------
-- Notifications (approvals, rejections, releases, returns, overdue)
-- ------------------------------------------------------------
CREATE TABLE notifications (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  user_id    INT NOT NULL,
  type       VARCHAR(30) NOT NULL,           -- approved|rejected|released|returned|overdue|info
  message    VARCHAR(500) NOT NULL,
  request_id INT NULL,
  is_read    TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_notif_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_notif_request FOREIGN KEY (request_id) REFERENCES requests(id) ON DELETE SET NULL
);

-- ------------------------------------------------------------
-- Audit log of every request status change
-- ------------------------------------------------------------
CREATE TABLE audit_log (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  user_id     INT NULL,                      -- actor (NULL = system)
  action      VARCHAR(50) NOT NULL,          -- submitted|approved|rejected|released|returned|cancelled|overdue_flagged
  entity_type VARCHAR(30) NOT NULL,          -- request|item|user|return|release
  entity_id   INT NOT NULL,
  details     JSON NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_audit_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX idx_requests_user_status ON requests(user_id, status);
CREATE INDEX idx_requests_status ON requests(status);
CREATE INDEX idx_notifications_user ON notifications(user_id, is_read);
CREATE INDEX idx_request_items_item ON request_items(item_id);
