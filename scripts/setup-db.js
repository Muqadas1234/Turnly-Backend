// Run once to setup database tables
require('dotenv').config();
const { Pool } = require('pg');

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DB_SSL === 'false' ? false : { rejectUnauthorized: false },});

const setupDatabase = async () => {
    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS users (
                id              SERIAL PRIMARY KEY,
                name            VARCHAR(100) NOT NULL,
                email           VARCHAR(150) UNIQUE NOT NULL,
                password_hash   TEXT NOT NULL,
                role            VARCHAR(20) NOT NULL DEFAULT 'patient',
                hospital_id     INTEGER,
                fcm_token       TEXT,
                is_verified     BOOLEAN DEFAULT false,
                created_at      TIMESTAMP DEFAULT NOW(),
                updated_at      TIMESTAMP DEFAULT NOW()
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS email_otps (
                id          SERIAL PRIMARY KEY,
                user_id     INTEGER REFERENCES users(id) ON DELETE CASCADE,
                otp_code    VARCHAR(6) NOT NULL,
                is_used     BOOLEAN DEFAULT false,
                expires_at  TIMESTAMP NOT NULL,
                created_at  TIMESTAMP DEFAULT NOW()
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS hospitals (
                id                      SERIAL PRIMARY KEY,
                name                    VARCHAR(200) NOT NULL,
                hospital_type           VARCHAR(50) DEFAULT 'Private',
                address                 TEXT,
                city                    VARCHAR(100),
                phone                   VARCHAR(20),
                email                   VARCHAR(150),
                opd_timings             VARCHAR(100),
                logo_url                TEXT,
                status                  VARCHAR(20) DEFAULT 'pending',
                manager_id              INTEGER REFERENCES users(id),
                manager_name            VARCHAR(100),
                manager_email           VARCHAR(150),
                manager_phone           VARCHAR(30),
                manager_designation     VARCHAR(100),
                manager_cnic_front_data BYTEA,
                manager_cnic_front_name VARCHAR(255),
                manager_cnic_front_size VARCHAR(50),
                manager_cnic_front_type VARCHAR(50),
                manager_cnic_back_data  BYTEA,
                manager_cnic_back_name  VARCHAR(255),
                manager_cnic_back_size  VARCHAR(50),
                manager_cnic_back_type  VARCHAR(50),
                license_doc_name        VARCHAR(255),
                license_doc_size        VARCHAR(50),
                license_doc_url         TEXT,
                certificate_doc_name    VARCHAR(255),
                certificate_doc_size    VARCHAR(50),
                certificate_doc_url     TEXT,
                rejection_reason        TEXT,
                suspension_reason       TEXT,
                latitude                DECIMAL(10, 8),
                longitude               DECIMAL(11, 8),
                logo_data               BYTEA,
                logo_name               VARCHAR(255),
                document_data           BYTEA,
                document_name           VARCHAR(255),
                document_type           VARCHAR(100),
                certificate_data        BYTEA,
                certificate_data_type   VARCHAR(100),
                created_at              TIMESTAMP DEFAULT NOW(),
                updated_at              TIMESTAMP DEFAULT NOW()
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS admin_audit_log (
                id              BIGSERIAL PRIMARY KEY,
                admin_user_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
                action          VARCHAR(60) NOT NULL,
                resource_type   VARCHAR(50) NOT NULL,
                resource_id     INTEGER,
                details         JSONB NOT NULL DEFAULT '{}'::jsonb,
                created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );
        `);

        await pool.query(`
            CREATE INDEX IF NOT EXISTS admin_audit_log_created_idx
                ON admin_audit_log (created_at DESC);
            CREATE INDEX IF NOT EXISTS admin_audit_log_resource_idx
                ON admin_audit_log (resource_type, resource_id);
        `);

        // Safe column additions for existing databases
        await pool.query(`
            ALTER TABLE hospitals
                ADD COLUMN IF NOT EXISTS hospital_type VARCHAR(50) DEFAULT 'Private',
                ADD COLUMN IF NOT EXISTS opd_timings VARCHAR(100),
                ADD COLUMN IF NOT EXISTS manager_name VARCHAR(100),
                ADD COLUMN IF NOT EXISTS manager_email VARCHAR(150),
                ADD COLUMN IF NOT EXISTS manager_phone VARCHAR(30),
                ADD COLUMN IF NOT EXISTS manager_designation VARCHAR(100),
                ADD COLUMN IF NOT EXISTS manager_cnic_front_data BYTEA,
                ADD COLUMN IF NOT EXISTS manager_cnic_front_name VARCHAR(255),
                ADD COLUMN IF NOT EXISTS manager_cnic_front_size VARCHAR(50),
                ADD COLUMN IF NOT EXISTS manager_cnic_front_type VARCHAR(50),
                ADD COLUMN IF NOT EXISTS manager_cnic_back_data BYTEA,
                ADD COLUMN IF NOT EXISTS manager_cnic_back_name VARCHAR(255),
                ADD COLUMN IF NOT EXISTS manager_cnic_back_size VARCHAR(50),
                ADD COLUMN IF NOT EXISTS manager_cnic_back_type VARCHAR(50),
                ADD COLUMN IF NOT EXISTS logo_data BYTEA,
                ADD COLUMN IF NOT EXISTS logo_name VARCHAR(255),
                ADD COLUMN IF NOT EXISTS document_data BYTEA,
                ADD COLUMN IF NOT EXISTS document_name VARCHAR(255),
                ADD COLUMN IF NOT EXISTS document_type VARCHAR(100),
                ADD COLUMN IF NOT EXISTS certificate_data BYTEA,
                ADD COLUMN IF NOT EXISTS certificate_data_type VARCHAR(100),
                ADD COLUMN IF NOT EXISTS license_doc_name VARCHAR(255),
                ADD COLUMN IF NOT EXISTS license_doc_size VARCHAR(50),
                ADD COLUMN IF NOT EXISTS license_doc_url TEXT,
                ADD COLUMN IF NOT EXISTS certificate_doc_name VARCHAR(255),
                ADD COLUMN IF NOT EXISTS certificate_doc_size VARCHAR(50),
                ADD COLUMN IF NOT EXISTS certificate_doc_url TEXT,
                ADD COLUMN IF NOT EXISTS rejection_reason TEXT,
                ADD COLUMN IF NOT EXISTS suspension_reason TEXT;
        `);
            await pool.query(`
    ALTER TABLE hospitals
    ALTER COLUMN manager_id DROP NOT NULL;
`);
        // Migrate legacy friend-backend column names into the canonical schema.
        // Dynamic SQL is used so this also runs when the legacy columns do not exist.
        await pool.query(`
            DO $$
            BEGIN
                IF EXISTS (
                    SELECT 1 FROM information_schema.columns
                    WHERE table_schema = current_schema() AND table_name = 'hospitals' AND column_name = 'type'
                ) THEN
                    EXECUTE 'UPDATE hospitals SET hospital_type = type WHERE type IS NOT NULL AND (hospital_type IS NULL OR hospital_type = ''Private'')';
                END IF;
                IF EXISTS (
                    SELECT 1 FROM information_schema.columns
                    WHERE table_schema = current_schema() AND table_name = 'hospitals' AND column_name = 'rejection_note'
                ) THEN
                    EXECUTE 'UPDATE hospitals SET rejection_reason = rejection_note WHERE rejection_reason IS NULL AND rejection_note IS NOT NULL';
                END IF;
            END $$;
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS departments (
                id                  SERIAL PRIMARY KEY,
                hospital_id         INTEGER REFERENCES hospitals(id) ON DELETE CASCADE,
                name                VARCHAR(100) NOT NULL,
                description         TEXT,
                daily_token_limit   INTEGER DEFAULT 50,
                is_active           BOOLEAN DEFAULT true,
                icon_key            VARCHAR(50) DEFAULT 'general',
                created_at          TIMESTAMP DEFAULT NOW(),
                updated_at          TIMESTAMP DEFAULT NOW()
            );
        `);

        await pool.query(`
            ALTER TABLE departments
                ADD COLUMN IF NOT EXISTS daily_token_limit INTEGER DEFAULT 50,
                ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true,
                ADD COLUMN IF NOT EXISTS icon_key VARCHAR(50) DEFAULT 'general',
                ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW();
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS doctors (
                id                  SERIAL PRIMARY KEY,
                hospital_id         INTEGER REFERENCES hospitals(id) ON DELETE CASCADE,
                department_id       INTEGER REFERENCES departments(id) ON DELETE SET NULL,
                name                VARCHAR(100) NOT NULL,
                specialization      VARCHAR(100),
                qualification       VARCHAR(200),
                experience_years    INTEGER,
                photo_url           TEXT,
                avg_consult_minutes INTEGER DEFAULT 10,
                is_available        BOOLEAN DEFAULT true,
                created_at          TIMESTAMP DEFAULT NOW()
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS tokens (
                id              SERIAL PRIMARY KEY,
                token_number    INTEGER NOT NULL,
                patient_id      INTEGER REFERENCES users(id) ON DELETE CASCADE,
                doctor_id       INTEGER REFERENCES doctors(id),
                hospital_id     INTEGER REFERENCES hospitals(id),
                department_id   INTEGER REFERENCES departments(id),
                patient_name    VARCHAR(100),
                status          VARCHAR(20) DEFAULT 'waiting',
                booking_date    DATE NOT NULL DEFAULT CURRENT_DATE,
                estimated_time  TIME,
                called_at       TIMESTAMP,
                completed_at    TIMESTAMP,
                created_at      TIMESTAMP DEFAULT NOW()
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS family_members (
                id          SERIAL PRIMARY KEY,
                user_id     INTEGER REFERENCES users(id) ON DELETE CASCADE,
                name        VARCHAR(100) NOT NULL,
                relation    VARCHAR(50),
                age         INTEGER,
                created_at  TIMESTAMP DEFAULT NOW()
            );
        `);

        // ------------------------------------------------------------------
        // v2 additions: doctors schedule, token queue fields, counters, notifications
        // (all statements are idempotent - safe to run on an existing database)
        // ------------------------------------------------------------------
        await pool.query(`
            ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(30);
            ALTER TABLE email_otps ADD COLUMN IF NOT EXISTS purpose VARCHAR(20) DEFAULT 'verify';
        `);

        await pool.query(`
            ALTER TABLE doctors
                ADD COLUMN IF NOT EXISTS schedule_days TEXT[] DEFAULT ARRAY['Mon','Tue','Wed','Thu','Fri','Sat'],
                ADD COLUMN IF NOT EXISTS schedule_from VARCHAR(5) DEFAULT '09:00',
                ADD COLUMN IF NOT EXISTS schedule_to VARCHAR(5) DEFAULT '17:00',
                ADD COLUMN IF NOT EXISTS daily_token_limit INTEGER DEFAULT 40,
                ADD COLUMN IF NOT EXISTS room VARCHAR(40),
                ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW();
        `);

        // running average of consultation time needs decimals
        await pool.query(`
            DO $$
            BEGIN
                IF EXISTS (SELECT 1 FROM information_schema.columns
                           WHERE table_name = 'doctors' AND column_name = 'avg_consult_minutes' AND data_type = 'integer') THEN
                    ALTER TABLE doctors ALTER COLUMN avg_consult_minutes TYPE NUMERIC(5,1);
                END IF;
            END $$;
        `);

        await pool.query(`
            ALTER TABLE tokens
                ADD COLUMN IF NOT EXISTS family_member_id INTEGER REFERENCES family_members(id) ON DELETE SET NULL,
                ADD COLUMN IF NOT EXISTS patient_age INTEGER,
                ADD COLUMN IF NOT EXISTS patient_phone VARCHAR(40),
                ADD COLUMN IF NOT EXISTS patient_gender VARCHAR(20),
                ADD COLUMN IF NOT EXISTS relation VARCHAR(50) DEFAULT 'self',
                ADD COLUMN IF NOT EXISTS priority SMALLINT DEFAULT 0,
                ADD COLUMN IF NOT EXISTS priority_category VARCHAR(20),
                ADD COLUMN IF NOT EXISTS priority_status VARCHAR(20) DEFAULT 'none',
                ADD COLUMN IF NOT EXISTS ahead_count INTEGER,
                ADD COLUMN IF NOT EXISTS eta_minutes INTEGER,
                ADD COLUMN IF NOT EXISTS near_notified BOOLEAN DEFAULT false,
                ADD COLUMN IF NOT EXISTS notes TEXT,
                ADD COLUMN IF NOT EXISTS started_at TIMESTAMP,
                ADD COLUMN IF NOT EXISTS skipped_at TIMESTAMP,
                ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMP,
                ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW();
        `);

        // Convert the legacy active-token state used by the original patient module.
        await pool.query(`UPDATE tokens SET status = 'serving' WHERE status = 'in_progress'`);

        // one row per doctor per day: the atomic upsert on this row hands out token numbers safely
        await pool.query(`
            CREATE TABLE IF NOT EXISTS token_counters (
                doctor_id       INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
                counter_date    DATE NOT NULL,
                last_number     INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (doctor_id, counter_date)
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS notifications (
                id          SERIAL PRIMARY KEY,
                user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                type        VARCHAR(40) NOT NULL,
                title       VARCHAR(150) NOT NULL,
                body        TEXT NOT NULL,
                data        JSONB NOT NULL DEFAULT '{}',
                is_read     BOOLEAN NOT NULL DEFAULT false,
                created_at  TIMESTAMP DEFAULT NOW()
            );
        `);
                  // One row per device so a user can be signed in on phone + web + tablet.
        // users.fcm_token stays for backward compatibility (legacy single-token clients).
        await pool.query(`
            CREATE TABLE IF NOT EXISTS user_devices (
                id            SERIAL PRIMARY KEY,
                user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                fcm_token     TEXT NOT NULL UNIQUE,
                platform      VARCHAR(10),
                created_at    TIMESTAMP DEFAULT NOW(),
                last_seen_at  TIMESTAMP DEFAULT NOW()
            );
        `);
        await pool.query(`
            INSERT INTO user_devices (user_id, fcm_token, platform)
            SELECT id, fcm_token, 'unknown' FROM users WHERE fcm_token IS NOT NULL
            ON CONFLICT (fcm_token) DO NOTHING;
        `);
        await pool.query(`CREATE INDEX IF NOT EXISTS user_devices_user_idx ON user_devices (user_id)`);

        // Ensure tokens.patient_id cascades on user deletion
        await pool.query(`
            DO $$
            BEGIN
                ALTER TABLE tokens DROP CONSTRAINT IF EXISTS tokens_patient_id_fkey;
                ALTER TABLE tokens ADD CONSTRAINT tokens_patient_id_fkey FOREIGN KEY (patient_id) REFERENCES users(id) ON DELETE CASCADE;
            EXCEPTION WHEN OTHERS THEN NULL;
            END $$;
        `);
        const indexes = [
            
            // a token number is unique per doctor per day
            `CREATE UNIQUE INDEX IF NOT EXISTS tokens_number_uq ON tokens (doctor_id, booking_date, token_number)`,
            // the same person cannot hold two live tokens with one doctor on one day
            `CREATE UNIQUE INDEX IF NOT EXISTS tokens_one_active_uq ON tokens (doctor_id, booking_date, patient_id, COALESCE(family_member_id, 0)) WHERE status IN ('waiting','serving')`,
            `CREATE INDEX IF NOT EXISTS tokens_queue_idx ON tokens (doctor_id, booking_date, status)`,
            `CREATE INDEX IF NOT EXISTS tokens_patient_idx ON tokens (patient_id, booking_date)`,
            `CREATE INDEX IF NOT EXISTS tokens_hospital_idx ON tokens (hospital_id, booking_date)`,
            `CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications (user_id, created_at DESC)`,
            `CREATE INDEX IF NOT EXISTS hospitals_status_idx ON hospitals (status)`,
            `CREATE INDEX IF NOT EXISTS doctors_hospital_idx ON doctors (hospital_id)`,
        ];
        for (const sql of indexes) {
            try {
                await pool.query(sql);
            } catch (e) {
                console.warn('Index skipped (existing data conflicts?):', e.message);
            }
        }

        await pool.query(`
            DO $$
            BEGIN
                IF NOT EXISTS (
                    SELECT 1 FROM information_schema.table_constraints
                    WHERE constraint_name = 'fk_user_hospital'
                ) THEN
                    ALTER TABLE users ADD CONSTRAINT fk_user_hospital
                        FOREIGN KEY (hospital_id) REFERENCES hospitals(id);
                END IF;
            END $$;
        `);

        // ------------------------------------------------------------------
        // v3 Manager Portal Redesign tables & columns (idempotent)
        // ------------------------------------------------------------------
        await pool.query(`
            ALTER TABLE hospitals
                ADD COLUMN IF NOT EXISTS emergency_phone VARCHAR(30),
                ADD COLUMN IF NOT EXISTS facilities TEXT[] DEFAULT ARRAY[]::TEXT[],
                ADD COLUMN IF NOT EXISTS description TEXT,
                ADD COLUMN IF NOT EXISTS setup_completed BOOLEAN DEFAULT false;
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS master_departments (
                id                      SERIAL PRIMARY KEY,
                name                    VARCHAR(100) UNIQUE NOT NULL,
                icon_key                VARCHAR(50) DEFAULT 'general',
                is_approved             BOOLEAN DEFAULT true,
                requested_by_hospital_id INTEGER REFERENCES hospitals(id) ON DELETE SET NULL,
                created_at              TIMESTAMP DEFAULT NOW()
            );
        `);

        const seedMasterDepts = [
            ['Cardiology', 'cardiology'],
            ['Dermatology', 'dermatology'],
            ['ENT (Ear, Nose & Throat)', 'ent'],
            ['General Medicine', 'general'],
            ['Gynecology & Obstetrics', 'gynecology'],
            ['Neurology', 'neurology'],
            ['Ophthalmology (Eye)', 'eye'],
            ['Orthopedics', 'orthopedics'],
            ['Pediatrics', 'pediatrics'],
            ['Psychiatry', 'psychiatry'],
            ['Pulmonology', 'pulmonology'],
            ['Urology', 'urology'],
            ['Dentistry', 'dental'],
            ['Emergency / OPD', 'emergency'],
            ['Radiology', 'radiology'],
        ];
        for (const [deptName, iconKey] of seedMasterDepts) {
            await pool.query(
                `INSERT INTO master_departments (name, icon_key, is_approved)
                 VALUES ($1, $2, true)
                 ON CONFLICT (name) DO NOTHING`,
                [deptName, iconKey]
            );
        }

        await pool.query(`
            ALTER TABLE departments
                ADD COLUMN IF NOT EXISTS master_department_id INTEGER REFERENCES master_departments(id) ON DELETE SET NULL,
                ADD COLUMN IF NOT EXISTS approval_status VARCHAR(20) DEFAULT 'approved';
        `);

        await pool.query(`
            ALTER TABLE doctors
                ADD COLUMN IF NOT EXISTS gender VARCHAR(20) DEFAULT 'Male',
                ADD COLUMN IF NOT EXISTS fee INTEGER DEFAULT 0,
                ADD COLUMN IF NOT EXISTS pmdc_number VARCHAR(60),
                ADD COLUMN IF NOT EXISTS about TEXT,
                ADD COLUMN IF NOT EXISTS photo_base64 TEXT,
                ADD COLUMN IF NOT EXISTS leave_status VARCHAR(20) DEFAULT 'available';
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS doctor_schedules (
                id                    SERIAL PRIMARY KEY,
                doctor_id             INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
                day_of_week           VARCHAR(3) NOT NULL,
                shift_index           INTEGER NOT NULL DEFAULT 1,
                start_time            VARCHAR(5) NOT NULL,
                end_time              VARCHAR(5) NOT NULL,
                slot_minutes          INTEGER NOT NULL DEFAULT 10,
                total_tokens          INTEGER NOT NULL DEFAULT 24,
                walkin_reserve        INTEGER NOT NULL DEFAULT 0,
                advance_booking_days  INTEGER NOT NULL DEFAULT 3,
                is_active             BOOLEAN DEFAULT true,
                created_at            TIMESTAMP DEFAULT NOW(),
                updated_at            TIMESTAMP DEFAULT NOW()
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS doctor_leaves (
                id          SERIAL PRIMARY KEY,
                doctor_id   INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
                hospital_id INTEGER NOT NULL REFERENCES hospitals(id) ON DELETE CASCADE,
                leave_date  DATE NOT NULL,
                reason      TEXT,
                created_at  TIMESTAMP DEFAULT NOW(),
                UNIQUE (doctor_id, leave_date)
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS hospital_holidays (
                id           SERIAL PRIMARY KEY,
                hospital_id  INTEGER NOT NULL REFERENCES hospitals(id) ON DELETE CASCADE,
                holiday_date DATE NOT NULL,
                title        VARCHAR(120),
                created_at   TIMESTAMP DEFAULT NOW(),
                UNIQUE (hospital_id, holiday_date)
            );
        `);

        await pool.query(`
            CREATE TABLE IF NOT EXISTS token_settings (
                hospital_id           INTEGER PRIMARY KEY REFERENCES hospitals(id) ON DELETE CASCADE,
                booking_enabled       BOOLEAN DEFAULT true,
                allow_patient_cancel  BOOLEAN DEFAULT true,
                cancel_cutoff_minutes INTEGER DEFAULT 60,
                payment_mode          VARCHAR(30) DEFAULT 'pay_at_hospital',
                language              VARCHAR(10) DEFAULT 'en',
                updated_at            TIMESTAMP DEFAULT NOW()
            );
        `);

        await pool.query(`CREATE INDEX IF NOT EXISTS doctor_schedules_doc_idx ON doctor_schedules (doctor_id)`);
        await pool.query(`CREATE INDEX IF NOT EXISTS doctor_leaves_doc_date_idx ON doctor_leaves (doctor_id, leave_date)`);
        await pool.query(`CREATE INDEX IF NOT EXISTS hospital_holidays_hosp_date_idx ON hospital_holidays (hospital_id, holiday_date)`);

        // Backfill existing doctors' schedules & default fee once if they have no doctor_schedules rows yet
        await pool.query(`
            UPDATE doctors SET fee = 500 WHERE COALESCE(fee, 0) = 0 AND schedule_from IS NOT NULL;
        `);
        await pool.query(`
            INSERT INTO doctor_schedules (doctor_id, day_of_week, shift_index, start_time, end_time, slot_minutes, total_tokens, walkin_reserve, advance_booking_days)
            SELECT d.id, day_val, 1, COALESCE(d.schedule_from, '09:00'), COALESCE(d.schedule_to, '17:00'),
                   GREATEST(5, COALESCE(ROUND(d.avg_consult_minutes)::int, 10)),
                   COALESCE(d.daily_token_limit, 40), 0, 7
              FROM doctors d
              CROSS JOIN LATERAL unnest(COALESCE(d.schedule_days, ARRAY['Mon','Tue','Wed','Thu','Fri','Sat'])) AS day_val
             WHERE NOT EXISTS (SELECT 1 FROM doctor_schedules ds WHERE ds.doctor_id = d.id);
        `);

        console.log('Database tables ready');
        process.exit(0);
    } catch (error) {
        console.error('Setup error:', error.message);
        process.exit(1);
    }
};

setupDatabase();
