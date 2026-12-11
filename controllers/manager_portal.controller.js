const pool = require('../config/db');
const { tx } = require('../utils/db');
const { AppError, needId } = require('../utils/http');
const { todayStr, isDateStr } = require('../utils/dates');
const { notifyUser } = require('../services/notify');

// GET /api/manager/summary
const getDashboardSummary = async (req, res) => {
    const hospitalId = req.hospital.id;
    const today = todayStr();

    const [docCount, deptCount, tokenCount, leaveDocs, warnings] = await Promise.all([
        pool.query('SELECT COUNT(*)::int AS n FROM doctors WHERE hospital_id = $1', [hospitalId]),
        pool.query("SELECT COUNT(*)::int AS n FROM departments WHERE hospital_id = $1 AND COALESCE(approval_status, 'approved') = 'approved'", [hospitalId]),
        pool.query('SELECT COUNT(*)::int AS n FROM tokens WHERE hospital_id = $1 AND booking_date = $2', [hospitalId, today]),
        pool.query(
            `SELECT COUNT(DISTINCT d.id)::int AS n
               FROM doctors d
               LEFT JOIN doctor_leaves dl ON dl.doctor_id = d.id AND dl.leave_date = $2::date
              WHERE d.hospital_id = $1 AND (d.leave_status = 'on_leave' OR dl.id IS NOT NULL)`,
            [hospitalId, today]
        ),
        pool.query(
            `SELECT d.id, d.name, d.department_id, COALESCE(d.fee, 0)::int AS fee,
                    (SELECT COUNT(*)::int FROM doctor_schedules ds WHERE ds.doctor_id = d.id AND ds.is_active = true) AS schedule_count
               FROM doctors d
              WHERE d.hospital_id = $1`,
            [hospitalId]
        ),
    ]);

    const warningItems = [];
    for (const d of warnings.rows) {
        const missing = [];
        if (!d.department_id) missing.push('department');
        if (Number(d.fee || 0) <= 0) missing.push('fee');
        if ((d.schedule_count || 0) === 0) missing.push('schedule');
        if (missing.length > 0) {
            warningItems.push({
                doctor_id: d.id,
                doctor_name: d.name,
                missing,
                message: `${d.name} has no ${missing.join(' & ')}, patients cannot see them.`,
            });
        }
    }

    res.json({
        success: true,
        summary: {
            total_doctors: docCount.rows[0].n,
            total_departments: deptCount.rows[0].n,
            todays_tokens: tokenCount.rows[0].n,
            doctors_on_leave_today: leaveDocs.rows[0].n,
            warnings: warningItems,
        },
    });
};

// GET /api/manager/leaves
const getLeavesAndHolidays = async (req, res) => {
    const hospitalId = req.hospital.id;
    const [leaves, holidays] = await Promise.all([
        pool.query(
            `SELECT dl.id, dl.doctor_id, dl.leave_date::text AS leave_date, dl.reason, d.name AS doctor_name
               FROM doctor_leaves dl
               JOIN doctors d ON d.id = dl.doctor_id
              WHERE dl.hospital_id = $1
              ORDER BY dl.leave_date ASC, d.name ASC`,
            [hospitalId]
        ),
        pool.query(
            `SELECT id, holiday_date::text AS holiday_date, title
               FROM hospital_holidays
              WHERE hospital_id = $1
              ORDER BY holiday_date ASC`,
            [hospitalId]
        ),
    ]);

    res.json({
        success: true,
        doctor_leaves: leaves.rows,
        hospital_holidays: holidays.rows,
    });
};

// PUT /api/manager/doctor-leaves
// Body: { doctor_id, dates: ['YYYY-MM-DD', ...], reason }
const saveDoctorLeaves = async (req, res) => {
    const hospitalId = req.hospital.id;
    const doctorId = needId(req.body?.doctor_id, 'doctor_id');
    const dates = Array.isArray(req.body?.dates) ? req.body.dates : [];
    const reason = (req.body?.reason || '').trim() || 'Doctor on leave';

    const doc = await pool.query('SELECT id FROM doctors WHERE id = $1 AND hospital_id = $2', [doctorId, hospitalId]);
    if (!doc.rows[0]) throw new AppError(404, 'Doctor not found in your hospital');

    for (const d of dates) {
        if (!isDateStr(d)) throw new AppError(400, `Invalid date: ${d}`);
    }

    const saved = await tx(async (c) => {
        await c.query('DELETE FROM doctor_leaves WHERE doctor_id = $1 AND hospital_id = $2', [doctorId, hospitalId]);
        const inserted = [];
        for (const d of [...new Set(dates)]) {
            const r = await c.query(
                `INSERT INTO doctor_leaves (doctor_id, hospital_id, leave_date, reason)
                 VALUES ($1, $2, $3::date, $4)
                 ON CONFLICT (doctor_id, leave_date) DO UPDATE SET reason = EXCLUDED.reason
                 RETURNING id, doctor_id, leave_date::text AS leave_date, reason`,
                [doctorId, hospitalId, d, reason]
            );
            inserted.push(r.rows[0]);
        }
        return inserted;
    });

    if (saved.length > 0) {
        const leaveDates = saved.map((s) => s.leave_date);
        const { rows: affected } = await pool.query(
            `SELECT t.id, t.patient_id, t.token_number, t.booking_date::text AS token_date, d.name AS doctor_name
             FROM tokens t
             JOIN doctors d ON d.id = t.doctor_id
             WHERE t.doctor_id = $1 AND t.booking_date = ANY($2::date[]) AND t.status = 'waiting'`,
            [doctorId, leaveDates]
        );
        for (const t of affected) {
            await notifyUser(t.patient_id, {
                type: 'doctor_leave',
                title: 'Doctor on leave',
                body: `Dr. ${t.doctor_name} is on leave on ${t.token_date}. Your token #${t.token_number} may be affected.`,
                data: { token_id: t.id },
            });
        }
    }

    res.json({ success: true, message: 'Doctor leave dates saved', doctor_leaves: saved });
};

// DELETE /api/manager/doctor-leaves/:id
const deleteDoctorLeave = async (req, res) => {
    const id = needId(req.params.id, 'leave id');
    const { rows } = await pool.query(
        'DELETE FROM doctor_leaves WHERE id = $1 AND hospital_id = $2 RETURNING id',
        [id, req.hospital.id]
    );
    if (!rows[0]) throw new AppError(404, 'Leave record not found');
    res.json({ success: true, message: 'Leave removed' });
};

// POST /api/manager/holidays
// Body: { dates: ['YYYY-MM-DD', ...], title } OR { holiday_date: 'YYYY-MM-DD', title }
const addHospitalHolidays = async (req, res) => {
    const hospitalId = req.hospital.id;
    const rawDates = Array.isArray(req.body?.dates)
        ? req.body.dates
        : (req.body?.holiday_date ? [req.body.holiday_date] : []);
    if (rawDates.length === 0) throw new AppError(400, 'Select at least one holiday date');

    const title = (req.body?.title || '').trim() || 'Hospital Holiday';
    for (const d of rawDates) {
        if (!isDateStr(d)) throw new AppError(400, `Invalid date: ${d}`);
    }

    const inserted = [];
    for (const d of [...new Set(rawDates)]) {
        const r = await pool.query(
            `INSERT INTO hospital_holidays (hospital_id, holiday_date, title)
             VALUES ($1, $2::date, $3)
             ON CONFLICT (hospital_id, holiday_date) DO UPDATE SET title = EXCLUDED.title
             RETURNING id, holiday_date::text AS holiday_date, title`,
            [hospitalId, d, title]
        );
        inserted.push(r.rows[0]);
    }

    if (inserted.length > 0) {
        const holidayDates = inserted.map((h) => h.holiday_date);
        const { rows: affected } = await pool.query(
            `SELECT t.id, t.patient_id, t.token_number, t.booking_date::text AS token_date, h.name AS hospital_name
             FROM tokens t
             JOIN hospitals h ON h.id = t.hospital_id
             WHERE t.hospital_id = $1 AND t.booking_date = ANY($2::date[]) AND t.status = 'waiting'`,
            [hospitalId, holidayDates]
        );
        for (const t of affected) {
            await notifyUser(t.patient_id, {
                type: 'hospital_holiday',
                title,
                body: `${t.hospital_name} is closed on ${t.token_date} (${title}). Please reschedule token #${t.token_number}.`,
                data: { token_id: t.id },
            });
        }
    }

    res.status(201).json({ success: true, message: 'Hospital holiday(s) saved', hospital_holidays: inserted });
};

// DELETE /api/manager/holidays/:id
const deleteHospitalHoliday = async (req, res) => {
    const id = needId(req.params.id, 'holiday id');
    const { rows } = await pool.query(
        'DELETE FROM hospital_holidays WHERE id = $1 AND hospital_id = $2 RETURNING id',
        [id, req.hospital.id]
    );
    if (!rows[0]) throw new AppError(404, 'Holiday not found');
    res.json({ success: true, message: 'Holiday removed' });
};

// GET /api/manager/settings
const getTokenSettings = async (req, res) => {
    const hospitalId = req.hospital.id;
    let { rows } = await pool.query('SELECT * FROM token_settings WHERE hospital_id = $1', [hospitalId]);
    if (!rows[0]) {
        const ins = await pool.query(
            `INSERT INTO token_settings (hospital_id) VALUES ($1) RETURNING *`,
            [hospitalId]
        );
        rows = ins.rows;
    }
    res.json({ success: true, settings: rows[0] });
};

// PUT /api/manager/settings
const updateTokenSettings = async (req, res) => {
    const hospitalId = req.hospital.id;
    const b = req.body || {};

    const allowedPayments = ['pay_at_hospital', 'online', 'both'];
    if (b.payment_mode !== undefined && !allowedPayments.includes(b.payment_mode)) {
        throw new AppError(400, `payment_mode must be one of: ${allowedPayments.join(', ')}`);
    }
    const allowedLangs = ['en', 'ur'];
    if (b.language !== undefined && !allowedLangs.includes(b.language)) {
        throw new AppError(400, 'language must be en or ur');
    }

    const { rows } = await pool.query(
        `INSERT INTO token_settings (hospital_id, booking_enabled, allow_patient_cancel, cancel_cutoff_minutes, payment_mode, language, updated_at)
         VALUES ($1, COALESCE($2, true), COALESCE($3, true), COALESCE($4, 60), COALESCE($5, 'pay_at_hospital'), COALESCE($6, 'en'), NOW())
         ON CONFLICT (hospital_id) DO UPDATE SET
            booking_enabled = COALESCE($2, token_settings.booking_enabled),
            allow_patient_cancel = COALESCE($3, token_settings.allow_patient_cancel),
            cancel_cutoff_minutes = COALESCE($4, token_settings.cancel_cutoff_minutes),
            payment_mode = COALESCE($5, token_settings.payment_mode),
            language = COALESCE($6, token_settings.language),
            updated_at = NOW()
         RETURNING *`,
        [
            hospitalId,
            b.booking_enabled !== undefined ? Boolean(b.booking_enabled) : null,
            b.allow_patient_cancel !== undefined ? Boolean(b.allow_patient_cancel) : null,
            b.cancel_cutoff_minutes != null ? Math.max(0, parseInt(b.cancel_cutoff_minutes, 10) || 0) : null,
            b.payment_mode ?? null,
            b.language ?? null,
        ]
    );

    res.json({ success: true, message: 'Settings updated', settings: rows[0] });
};

module.exports = {
    getDashboardSummary,
    getLeavesAndHolidays,
    saveDoctorLeaves,
    deleteDoctorLeave,
    addHospitalHolidays,
    deleteHospitalHoliday,
    getTokenSettings,
    updateTokenSettings,
};
