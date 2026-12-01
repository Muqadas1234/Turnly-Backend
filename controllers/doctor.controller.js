const pool = require('../config/db');
const { tx } = require('../utils/db');
const { AppError, needId } = require('../utils/http');
const { DAYS, todayStr, isDateStr, isHM, parseHM, weekday } = require('../utils/dates');

const DAY_ORDER = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function parseSchedule(b) {
    const out = {};
    if (b.schedule_days !== undefined) {
        if (!Array.isArray(b.schedule_days) || !b.schedule_days.every((d) => DAYS.includes(d))) {
            throw new AppError(400, 'schedule_days must be an array of Mon, Tue, Wed, Thu, Fri, Sat, Sun');
        }
        out.schedule_days = DAY_ORDER.filter((d) => b.schedule_days.includes(d));
    }
    for (const k of ['schedule_from', 'schedule_to']) {
        if (b[k] !== undefined && b[k] !== null && b[k] !== '') {
            if (!isHM(b[k])) throw new AppError(400, `${k} must be 24h HH:MM`);
            out[k] = b[k];
        }
    }
    if (out.schedule_from && out.schedule_to && parseHM(out.schedule_from) >= parseHM(out.schedule_to)) {
        throw new AppError(400, 'schedule_to must be after schedule_from');
    }
    return out;
}

function parseLimit(v) {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 500) {
        throw new AppError(400, 'daily_token_limit must be a number between 1 and 500');
    }
    return n;
}

async function checkDepartment(hospitalId, departmentId) {
    const r = await pool.query('SELECT id FROM departments WHERE id = $1 AND hospital_id = $2', [departmentId, hospitalId]);
    if (!r.rows[0]) throw new AppError(400, 'department_id does not belong to your hospital');
}

// GET /api/doctors?department_id=&search=   (manager's own hospital)
const listMyDoctors = async (req, res) => {
    const params = [req.hospital.id, todayStr()];
    let extra = '';
    if (req.query.department_id) {
        params.push(parseInt(req.query.department_id, 10) || 0);
        extra += ` AND d.department_id = $${params.length}`;
    }
    if (req.query.search) {
        params.push(`%${req.query.search}%`);
        extra += ` AND (d.name ILIKE $${params.length} OR d.specialization ILIKE $${params.length})`;
    }
    const { rows } = await pool.query(
        `SELECT d.*,
                dep.name AS department_name,
                COALESCE(c.last_number, 0)::int AS tokens_issued_today,
                (SELECT COUNT(*)::int FROM doctor_schedules ds WHERE ds.doctor_id = d.id AND ds.is_active = true) AS schedule_count,
                COALESCE((
                    SELECT json_agg(ds ORDER BY array_position(ARRAY['Mon','Tue','Wed','Thu','Fri','Sat','Sun'], ds.day_of_week), ds.shift_index)
                      FROM doctor_schedules ds
                     WHERE ds.doctor_id = d.id AND ds.is_active = true
                ), '[]'::json) AS schedules
           FROM doctors d
           LEFT JOIN departments dep ON dep.id = d.department_id
           LEFT JOIN token_counters c ON c.doctor_id = d.id AND c.counter_date = $2::date
          WHERE d.hospital_id = $1 ${extra}
          ORDER BY dep.name NULLS LAST, d.name`,
        params
    );

    const doctors = rows.map((row) => {
        const hasSchedule = (row.schedule_count || 0) > 0;
        const hasFee = Number(row.fee || 0) > 0;
        const hasDepartment = row.department_id != null;
        return {
            ...row,
            has_schedule: hasSchedule,
            is_complete_for_patients: hasDepartment && hasFee && hasSchedule,
        };
    });

    res.json({ success: true, doctors });
};

// POST /api/doctors
const createDoctor = async (req, res) => {
    const b = req.body || {};
    if (!b.name || !String(b.name).trim()) throw new AppError(400, 'Doctor name is required');
    if (!b.department_id) throw new AppError(400, 'department_id is required');
    await checkDepartment(req.hospital.id, b.department_id);

    const fee = b.fee !== undefined && b.fee !== null ? Math.max(0, parseInt(b.fee, 10) || 0) : 0;
    const sched = parseSchedule(b);

    const { rows } = await pool.query(
        `INSERT INTO doctors (
            hospital_id, department_id, name, gender, specialization, qualification,
            experience_years, fee, pmdc_number, about, photo_url, photo_base64,
            avg_consult_minutes, is_available, leave_status,
            schedule_days, schedule_from, schedule_to, daily_token_limit, room
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::text[],$17,$18,$19,$20)
         RETURNING *`,
        [
            req.hospital.id,
            b.department_id,
            String(b.name).trim(),
            b.gender || 'Male',
            b.specialization || null,
            b.qualification || null,
            b.experience_years != null ? parseInt(b.experience_years, 10) : null,
            fee,
            b.pmdc_number || null,
            b.about || null,
            b.photo_url || null,
            b.photo_base64 || null,
            b.avg_consult_minutes != null ? Number(b.avg_consult_minutes) : 10,
            b.is_available !== undefined ? Boolean(b.is_available) : true,
            b.leave_status || 'available',
            sched.schedule_days || [],
            sched.schedule_from || null,
            sched.schedule_to || null,
            b.daily_token_limit != null ? parseLimit(b.daily_token_limit) : 40,
            b.room || null,
        ]
    );

    const doc = rows[0];
    // If client supplied legacy/initial schedule_days & times on create, mirror into doctor_schedules
    if (sched.schedule_days && sched.schedule_days.length > 0 && sched.schedule_from && sched.schedule_to) {
        for (const day of sched.schedule_days) {
            await pool.query(
                `INSERT INTO doctor_schedules (doctor_id, day_of_week, shift_index, start_time, end_time, slot_minutes, total_tokens)
                 VALUES ($1, $2, 1, $3, $4, $5, $6)`,
                [doc.id, day, sched.schedule_from, sched.schedule_to, doc.avg_consult_minutes || 10, doc.daily_token_limit || 40]
            );
        }
    }

    res.status(201).json({ success: true, message: 'Doctor added successfully', doctor: doc });
};

// PUT /api/doctors/:id
const updateDoctor = async (req, res) => {
    const id = needId(req.params.id, 'doctor id');
    const b = req.body || {};
    if (b.department_id) await checkDepartment(req.hospital.id, b.department_id);
    const sched = parseSchedule(b);

    const fee = b.fee !== undefined && b.fee !== null ? Math.max(0, parseInt(b.fee, 10) || 0) : null;

    const { rows } = await pool.query(
        `UPDATE doctors SET
            department_id = COALESCE($1, department_id),
            name = COALESCE($2, name),
            gender = COALESCE($3, gender),
            specialization = COALESCE($4, specialization),
            qualification = COALESCE($5, qualification),
            experience_years = COALESCE($6, experience_years),
            fee = COALESCE($7, fee),
            pmdc_number = COALESCE($8, pmdc_number),
            about = COALESCE($9, about),
            photo_url = COALESCE($10, photo_url),
            photo_base64 = COALESCE($11, photo_base64),
            avg_consult_minutes = COALESCE($12, avg_consult_minutes),
            is_available = COALESCE($13, is_available),
            leave_status = COALESCE($14, leave_status),
            schedule_days = COALESCE($15::text[], schedule_days),
            schedule_from = COALESCE($16, schedule_from),
            schedule_to = COALESCE($17, schedule_to),
            daily_token_limit = COALESCE($18, daily_token_limit),
            room = COALESCE($19, room),
            updated_at = NOW()
          WHERE id = $20 AND hospital_id = $21
          RETURNING *`,
        [
            b.department_id || null,
            b.name ? String(b.name).trim() : null,
            b.gender ?? null,
            b.specialization ?? null,
            b.qualification ?? null,
            b.experience_years != null ? parseInt(b.experience_years, 10) : null,
            fee,
            b.pmdc_number ?? null,
            b.about ?? null,
            b.photo_url ?? null,
            b.photo_base64 ?? null,
            b.avg_consult_minutes != null ? Number(b.avg_consult_minutes) : null,
            b.is_available !== undefined ? Boolean(b.is_available) : null,
            b.leave_status ?? null,
            sched.schedule_days || null,
            sched.schedule_from || null,
            sched.schedule_to || null,
            b.daily_token_limit != null ? parseLimit(b.daily_token_limit) : null,
            b.room ?? null,
            id,
            req.hospital.id,
        ]
    );
    if (!rows[0]) throw new AppError(404, 'Doctor not found');
    res.json({ success: true, message: 'Doctor updated successfully', doctor: rows[0] });
};

// PATCH /api/doctors/:id/toggle   (Available / On Leave or show/hide)
const toggleDoctor = async (req, res) => {
    const id = needId(req.params.id, 'doctor id');
    const b = req.body || {};
    let nextAvailable = b.is_available !== undefined ? Boolean(b.is_available) : null;
    let nextLeave = b.leave_status ?? null;

    if (nextLeave === 'on_leave') nextAvailable = false;
    if (nextLeave === 'available') nextAvailable = true;

    const { rows } = await pool.query(
        `UPDATE doctors
            SET is_available = COALESCE($1, NOT is_available),
                leave_status = COALESCE($2, CASE WHEN COALESCE($1, NOT is_available) THEN 'available' ELSE 'on_leave' END),
                updated_at = NOW()
          WHERE id = $3 AND hospital_id = $4
          RETURNING *`,
        [nextAvailable, nextLeave, id, req.hospital.id]
    );
    if (!rows[0]) throw new AppError(404, 'Doctor not found');
    res.json({ success: true, message: 'Doctor status updated', doctor: rows[0] });
};

// GET /api/doctors/:id/schedules
const getDoctorSchedules = async (req, res) => {
    const id = needId(req.params.id, 'doctor id');
    const own = await pool.query('SELECT id FROM doctors WHERE id = $1 AND hospital_id = $2', [id, req.hospital.id]);
    if (!own.rows[0]) throw new AppError(404, 'Doctor not found');

    const { rows } = await pool.query(
        `SELECT * FROM doctor_schedules
          WHERE doctor_id = $1 AND is_active = true
          ORDER BY array_position(ARRAY['Mon','Tue','Wed','Thu','Fri','Sat','Sun'], day_of_week), shift_index`,
        [id]
    );
    res.json({ success: true, schedules: rows });
};

// PUT /api/doctors/:id/schedules
// Body: { shifts: [{ day_of_week, shift_index, start_time, end_time, slot_minutes, total_tokens, walkin_reserve, advance_booking_days }] }
const saveDoctorSchedules = async (req, res) => {
    const id = needId(req.params.id, 'doctor id');
    const own = await pool.query('SELECT id FROM doctors WHERE id = $1 AND hospital_id = $2', [id, req.hospital.id]);
    if (!own.rows[0]) throw new AppError(404, 'Doctor not found');

    const shifts = Array.isArray(req.body?.shifts) ? req.body.shifts : [];
    if (shifts.length === 0) {
        throw new AppError(400, 'Please add at least one active day and shift');
    }

    for (const s of shifts) {
        if (!DAY_ORDER.includes(s.day_of_week)) {
            throw new AppError(400, `Invalid day_of_week: ${s.day_of_week}`);
        }
        if (!isHM(s.start_time) || !isHM(s.end_time) || parseHM(s.start_time) >= parseHM(s.end_time)) {
            throw new AppError(400, `End time must be after start time for ${s.day_of_week}`);
        }
    }

    const saved = await tx(async (c) => {
        await c.query('DELETE FROM doctor_schedules WHERE doctor_id = $1', [id]);
        const inserted = [];
        for (const s of shifts) {
            const slotMins = Math.max(5, parseInt(s.slot_minutes, 10) || 10);
            const totalMins = parseHM(s.end_time) - parseHM(s.start_time);
            const computed = Math.max(1, Math.floor(totalMins / slotMins));
            const totalTokens = s.total_tokens != null ? Math.max(1, parseInt(s.total_tokens, 10) || computed) : computed;
            const walkin = Math.max(0, Math.min(totalTokens, parseInt(s.walkin_reserve, 10) || 0));
            const advDays = Math.max(1, Math.min(30, parseInt(s.advance_booking_days, 10) || 3));

            const r = await c.query(
                `INSERT INTO doctor_schedules
                    (doctor_id, day_of_week, shift_index, start_time, end_time, slot_minutes, total_tokens, walkin_reserve, advance_booking_days, is_active)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true)
                 RETURNING *`,
                [id, s.day_of_week, parseInt(s.shift_index, 10) || 1, s.start_time, s.end_time, slotMins, totalTokens, walkin, advDays]
            );
            inserted.push(r.rows[0]);
        }

        // Sync summary columns onto doctors table for compatibility with patient browse & queue stats
        const uniqueDays = DAY_ORDER.filter((d) => inserted.some((x) => x.day_of_week === d));
        const earliestFrom = inserted.reduce((min, x) => (x.start_time < min ? x.start_time : min), inserted[0].start_time);
        const latestTo = inserted.reduce((max, x) => (x.end_time > max ? x.end_time : max), inserted[0].end_time);

        // Max total tokens per day across scheduled days
        const dayTotals = {};
        for (const x of inserted) {
            dayTotals[x.day_of_week] = (dayTotals[x.day_of_week] || 0) + x.total_tokens;
        }
        const dailyLimit = Math.max(...Object.values(dayTotals));
        const avgMins = inserted[0].slot_minutes || 10;

        await c.query(
            `UPDATE doctors
                SET schedule_days = $1::text[],
                    schedule_from = $2,
                    schedule_to = $3,
                    daily_token_limit = $4,
                    avg_consult_minutes = $5,
                    updated_at = NOW()
              WHERE id = $6`,
            [uniqueDays, earliestFrom, latestTo, dailyLimit, avgMins, id]
        );

        return inserted;
    });

    res.json({ success: true, message: 'Doctor schedule saved', schedules: saved });
};

// DELETE /api/doctors/:id
const deleteDoctor = async (req, res) => {
    const id = needId(req.params.id, 'doctor id');
    try {
        const { rows } = await pool.query('DELETE FROM doctors WHERE id = $1 AND hospital_id = $2 RETURNING id', [id, req.hospital.id]);
        if (!rows[0]) throw new AppError(404, 'Doctor not found');
    } catch (err) {
        if (err.code === '23503') {
            throw new AppError(409, 'This doctor has token history and cannot be deleted. Set status to On Leave instead.', 'HAS_HISTORY');
        }
        throw err;
    }
    res.json({ success: true, message: 'Doctor deleted successfully' });
};

// GET /api/doctors/:id?date=   (any logged-in user, approved hospitals only)
const getDoctor = async (req, res) => {
    const id = needId(req.params.id, 'doctor id');
    const date = isDateStr(req.query.date) ? req.query.date : todayStr();
    const { rows } = await pool.query(
        `SELECT d.*, dep.name AS department_name, h.name AS hospital_name, h.address AS hospital_address, h.city AS hospital_city,
                h.status AS hospital_status, h.manager_id, COALESCE(c.last_number, 0)::int AS tokens_issued
           FROM doctors d JOIN hospitals h ON h.id = d.hospital_id
           LEFT JOIN departments dep ON dep.id = d.department_id
           LEFT JOIN token_counters c ON c.doctor_id = d.id AND c.counter_date = $2::date
          WHERE d.id = $1`,
        [id, date]
    );
    const d = rows[0];
    if (!d || (d.hospital_status !== 'approved' && d.manager_id !== req.userId && req.userRole !== 'admin')) {
        throw new AppError(404, 'Doctor not found');
    }

    const q = await pool.query(
        `SELECT COUNT(*) FILTER (WHERE status = 'waiting')::int AS waiting, MAX(token_number) FILTER (WHERE status = 'serving') AS now_serving
           FROM tokens WHERE doctor_id = $1 AND booking_date = $2`,
        [id, date]
    );
    const avg = d.avg_consult_minutes || 10;
    const { manager_id, hospital_status, ...doctor } = d;
    res.json({
        success: true,
        doctor: { ...doctor, tokens_left: Math.max(0, d.daily_token_limit - d.tokens_issued) },
        works_on_date: (d.schedule_days || []).includes(weekday(date)),
        queue: {
            date,
            now_serving: q.rows[0].now_serving,
            waiting: q.rows[0].waiting,
            estimated_wait_if_booked_now: Math.round(q.rows[0].waiting * avg),
        },
    });
};

module.exports = {
    listMyDoctors,
    createDoctor,
    updateDoctor,
    toggleDoctor,
    getDoctorSchedules,
    saveDoctorSchedules,
    deleteDoctor,
    getDoctor,
};
