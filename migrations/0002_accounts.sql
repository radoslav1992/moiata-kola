-- Профили с вход по имейл (без парола), „гараж“ с коли и срокове.
-- Заменя reminders/reminder_tokens от 0001: функцията никога не е била включена
-- и двете таблици са празни в продукция (проверено на 29.12.2026 г.).
-- Кодът е изключен, докато тази миграция не се приложи (accountsReady в src/lib/reminders/types.ts).

DROP TABLE IF EXISTS reminder_tokens;
DROP TABLE IF EXISTS reminders;

CREATE TABLE users (
  -- AUTOINCREMENT: номер на изтрит профил не се дава на друг (връзките за отписване са подписани с него)
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  email      TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  -- Спрени писма (връзката „Спри напомнянията“). Профилът и колите остават.
  mail_off_at TEXT,
  -- Последно влизане или отваряне на гаража, ГГГГ-ММ-ДД: профил, неотварян 3 години, се трие
  seen_on    TEXT NOT NULL
);

-- Един ред на поискан код. flow е случаен ключ, който остава в браузъра, поискал кода.
-- Пазят се само хешове: на flow, на кода (HMAC) и на връзката от писмото.
CREATE TABLE login_codes (
  flow_hash  TEXT PRIMARY KEY,
  email      TEXT NOT NULL,
  code_hash  TEXT NOT NULL,
  link_hash  TEXT NOT NULL UNIQUE,
  -- Колата, от чиято проверка е поискан входът: { plate, gtp? }
  pending    TEXT,
  tries      INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX login_codes_created ON login_codes (created_at);

CREATE TABLE sessions (
  hash       TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE cars (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  plate      TEXT NOT NULL,
  label      TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (user_id, plate)
);

-- Последно известното състояние на всеки срок. valid_to NULL = регистърът не показва валиден.
CREATE TABLE deadlines (
  car_id        INTEGER NOT NULL REFERENCES cars (id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('vignette', 'go', 'gtp')),
  valid_from    TEXT,
  valid_to      TEXT,
  -- register: от официалния регистър; manual: вписана от потребителя
  source        TEXT NOT NULL DEFAULT 'register' CHECK (source IN ('register', 'manual')),
  detail        TEXT,
  -- Последната успешна справка, ГГГГ-ММ-ДД по българско време
  checked_on    TEXT NOT NULL,
  -- Денят, в който сме научили тази дата — от него зависи кои писма имат смисъл
  known_since   TEXT NOT NULL,
  -- Последният опит за справка от cron-а (и неуспешният): да не се повтаря в същия ден
  tried_on      TEXT,
  sent_14_at    TEXT,
  sent_3_at     TEXT,
  sent_1_at     TEXT,
  send_failures INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (car_id, kind)
);
CREATE INDEX deadlines_valid_to ON deadlines (valid_to);
