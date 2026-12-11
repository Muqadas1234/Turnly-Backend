const bcrypt = require('bcryptjs');
const pool = require('../config/db');
const { tx } = require('../utils/db');
const { AppError, needId } = require('../utils/http');

let schemaReady = false;
async function ensureReceptionistSchema() {
    if (schemaReady) return;
    await pool.query(`
        ALTER TABLE users ADD COLUMN IF NOT EXISTS hospital_id INTEGER REFERENCES hospitals(id) ON DELETE SET NULL;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
        CREATE TABLE IF NOT EXISTS receptionist_doctors (
            receptionist_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
            PRIMARY KEY (receptionist_id, doctor_id)
        );
    `);
    schemaReady = true;
}

// GET /api/manager/receptionists
const listReceptionists = async (req, res) => {
    await ensureReceptionistSchema();
    const { rows } = await pool.query(
        `SELECT u.id, u.name, u.email, u.phone, u.is_active, u.created_at,
                COALESCE(
                    json_agg(json_build_object('id', d.id, 'name', d.name, 'department_name', dept.name))
                    FILTER (WHERE d.id IS NOT NULL),
                    '[]'
                ) AS assigned_doctors
         FROM users u
         LEFT JOIN receptionist_doctors rd ON rd.receptionist_id = u.id
         LEFT JOIN doctors d ON d.id = rd.doctor_id
         LEFT JOIN departments dept ON dept.id = d.department_id
         WHERE u.hospital_id = $1 AND u.role = 'receptionist'
         GROUP BY u.id
         ORDER BY u.created_at DESC`,
        [req.hospital.id]
    );
    res.json({ success: true, receptionists: rows });
};

// POST /api/manager/receptionists
const createReceptionist = async (req, res) => {
    await ensureReceptionistSchema();
    const hospitalId = req.hospital.id;
    const name = (req.body?.name || '').trim();
    const email = (req.body?.email || '').trim().toLowerCase();
    const phone = (req.body?.phone || '').trim() || null;
    const password = req.body?.password || '';
    const doctorIds = Array.isArray(req.body?.doctor_ids) ? req.body.doctor_ids.map(Number).filter(Boolean) : [];

    if (!name) throw new AppError(400, 'Receptionist name is required');
    if (!email) throw new AppError(400, 'Email is required');
    if (password.length < 6) throw new AppError(400, 'Password must be at least 6 characters');
    if (doctorIds.length === 0) throw new AppError(400, 'Assign at least one doctor');

    const existing = await pool.query('SELECT id FROM users WHERE LOWER(email) = $1', [email]);
    if (existing.rows[0]) throw new AppError(409, 'An account with this email already exists');

    const validDocs = await pool.query(
        'SELECT id FROM doctors WHERE hospital_id = $1 AND id = ANY($2::int[])',
        [hospitalId, doctorIds]
    );
    if (validDocs.rows.length === 0) throw new AppError(400, 'Selected doctors do not belong to your hospital');

    const hash = await bcrypt.hash(password, 10);
    const created = await tx(async (c) => {
        const { rows } = await c.query(
            `INSERT INTO users (name, email, phone, password_hash, role, hospital_id, is_active, is_verified)
             VALUES ($1, $2, $3, $4, 'receptionist', $5, TRUE, TRUE)
             RETURNING id, name, email, phone, role, hospital_id, is_active, created_at`,
            [name, email, phone, hash, hospitalId]
        );
        const user = rows[0];
        for (const doc of validDocs.rows) {
            await c.query(
                'INSERT INTO receptionist_doctors (receptionist_id, doctor_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
                [user.id, doc.id]
            );
        }
        return user;
    });

    res.status(201).json({ success: true, message: 'Receptionist created', receptionist: created });
};

// PATCH /api/manager/receptionists/:id
const updateReceptionist = async (req, res) => {
    await ensureReceptionistSchema();
    const id = needId(req.params.id, 'receptionist id');
    const hospitalId = req.hospital.id;

    const { rows: found } = await pool.query(
        `SELECT id FROM users WHERE id = $1 AND hospital_id = $2 AND role = 'receptionist'`,
        [id, hospitalId]
    );
    if (!found[0]) throw new AppError(404, 'Receptionist not found');

    await tx(async (c) => {
        if (typeof req.body?.name === 'string' && req.body.name.trim()) {
            await c.query('UPDATE users SET name = $1 WHERE id = $2', [req.body.name.trim(), id]);
        }
        if (typeof req.body?.is_active === 'boolean') {
            await c.query('UPDATE users SET is_active = $1 WHERE id = $2', [req.body.is_active, id]);
        }
        if (Array.isArray(req.body?.doctor_ids)) {
            const doctorIds = req.body.doctor_ids.map(Number).filter(Boolean);
            const validDocs = await c.query(
                'SELECT id FROM doctors WHERE hospital_id = $1 AND id = ANY($2::int[])',
                [hospitalId, doctorIds]
            );
            await c.query('DELETE FROM receptionist_doctors WHERE receptionist_id = $1', [id]);
            for (const doc of validDocs.rows) {
                await c.query(
                    'INSERT INTO receptionist_doctors (receptionist_id, doctor_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
                    [id, doc.id]
                );
            }
        }
    });

    res.json({ success: true, message: 'Receptionist updated' });
};

// DELETE /api/manager/receptionists/:id
const deleteReceptionist = async (req, res) => {
    await ensureReceptionistSchema();
    const id = needId(req.params.id, 'receptionist id');
    const { rows } = await pool.query(
        `DELETE FROM users WHERE id = $1 AND hospital_id = $2 AND role = 'receptionist' RETURNING id`,
        [id, req.hospital.id]
    );
    if (!rows[0]) throw new AppError(404, 'Receptionist not found');
    res.json({ success: true, message: 'Receptionist removed' });
};

module.exports = {
    ensureReceptionistSchema,
    listReceptionists,
    createReceptionist,
    updateReceptionist,
    deleteReceptionist,
};
