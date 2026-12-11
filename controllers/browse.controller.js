// Patient-facing browsing: approved hospitals -> departments -> doctors
const pool = require('../config/db');
const { AppError, needId } = require('../utils/http');
const { todayStr, isDateStr } = require('../utils/dates');

// Fields a patient may see (no manager private documents)
const PUBLIC_COLS = `
    h.id, h.name, h.hospital_type, h.address, h.city, h.phone, h.emergency_phone,
    h.opd_timings, h.logo_url, h.facilities, h.description, h.status, h.latitude, h.longitude
`;

const BOOKABLE_DOCTOR_FILTER = `
    d.is_available
    AND COALESCE(d.leave_status, 'available') = 'available'
    AND d.department_id IS NOT NULL
    AND COALESCE(d.fee, 0) > 0
    AND EXISTS (SELECT 1 FROM doctor_schedules ds WHERE ds.doctor_id = d.id AND ds.is_active = true)
`;

// GET /api/hospitals?search=&city=&department=&lat=&lng=&page=&limit=
const listHospitals = async (req, res) => {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const search = (req.query.search || '').trim();
    const city = (req.query.city || '').trim();
    const department = (req.query.department || '').trim();
    const lat = parseFloat(req.query.lat);
    const lng = parseFloat(req.query.lng);

    const params = [];
    const where = [`h.status = 'approved'`];
    if (search) {
        params.push(`%${search}%`);
        const p = `$${params.length}`;
        where.push(`(
            h.name ILIKE ${p}
            OR h.city ILIKE ${p}
            OR h.address ILIKE ${p}
            OR EXISTS (
                SELECT 1 FROM departments dep
                 WHERE dep.hospital_id = h.id
                   AND dep.is_active
                   AND COALESCE(dep.approval_status, 'approved') = 'approved'
                   AND dep.name ILIKE ${p}
            )
            OR EXISTS (
                SELECT 1 FROM doctors d
                 WHERE d.hospital_id = h.id
                   AND ${BOOKABLE_DOCTOR_FILTER}
                   AND (d.name ILIKE ${p} OR d.specialization ILIKE ${p})
            )
        )`);
    }
    if (city) {
        params.push(city);
        where.push(`LOWER(h.city) = LOWER($${params.length})`);
    }
    if (department) {
        params.push(`%${department}%`);
        const p = `$${params.length}`;
        where.push(`EXISTS (
            SELECT 1 FROM departments dep
             WHERE dep.hospital_id = h.id
               AND dep.is_active
               AND COALESCE(dep.approval_status, 'approved') = 'approved'
               AND dep.name ILIKE ${p}
        )`);
    }

    let distance = 'NULL::float8';
    let order = 'h.name';
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
        params.push(lat, lng);
        const a = params.length - 1, b = params.length;
        distance = `(6371 * 2 * ASIN(SQRT(POWER(SIN(RADIANS(h.latitude::float8 - $${a}::float8) / 2), 2)
                    + COS(RADIANS($${a}::float8)) * COS(RADIANS(h.latitude::float8)) * POWER(SIN(RADIANS(h.longitude::float8 - $${b}::float8) / 2), 2))))`;
        order = 'distance_km ASC NULLS LAST, h.name';
    }
    params.push(limit, (page - 1) * limit);

    const { rows } = await pool.query(
        `SELECT ${PUBLIC_COLS}, ${distance} AS distance_km,
                COALESCE(ts.booking_enabled, true) AS booking_enabled,
                COALESCE(ts.payment_mode, 'pay_at_hospital') AS payment_mode,
                (SELECT COUNT(*)::int FROM doctors d
                  LEFT JOIN departments dep ON dep.id = d.department_id
                  WHERE d.hospital_id = h.id
                    AND ${BOOKABLE_DOCTOR_FILTER}
                    AND COALESCE(dep.is_active, true)
                    AND COALESCE(dep.approval_status, 'approved') = 'approved') AS doctor_count,
                COALESCE((
                    SELECT MIN(d.fee)::int FROM doctors d
                     LEFT JOIN departments dep ON dep.id = d.department_id
                     WHERE d.hospital_id = h.id
                       AND ${BOOKABLE_DOCTOR_FILTER}
                       AND COALESCE(dep.is_active, true)
                       AND COALESCE(dep.approval_status, 'approved') = 'approved'
                ), 0) AS min_fee,
                COALESCE((
                    SELECT ARRAY(
                        SELECT dep.name FROM departments dep
                         WHERE dep.hospital_id = h.id
                           AND dep.is_active
                           AND COALESCE(dep.approval_status, 'approved') = 'approved'
                         ORDER BY dep.name LIMIT 6
                    )
                ), ARRAY[]::text[]) AS department_names,
                COUNT(*) OVER()::int AS total
           FROM hospitals h
           LEFT JOIN token_settings ts ON ts.hospital_id = h.id
          WHERE ${where.join(' AND ')}
          ORDER BY ${order} LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
    );

    res.json({
        success: true,
        hospitals: rows.map(({ total, ...r }) => r),
        page,
        limit,
        total: rows[0] ? rows[0].total : 0,
    });
};

// GET /api/hospitals/cities
const listCities = async (req, res) => {
    const { rows } = await pool.query(
        `SELECT TRIM(city) AS city, COUNT(*)::int AS hospital_count
           FROM hospitals
          WHERE status = 'approved' AND city IS NOT NULL AND TRIM(city) <> ''
          GROUP BY TRIM(city)
          ORDER BY TRIM(city)`
    );
    res.json({
        success: true,
        cities: rows.map((r) => r.city),
        city_counts: rows,
    });
};

async function visibleHospital(req) {
    const id = needId(req.params.id, 'hospital id');
    const { rows } = await pool.query(`SELECT h.* FROM hospitals h WHERE h.id = $1`, [id]);
    const hos = rows[0];
    const staff = hos && (req.userRole === 'admin' || hos.manager_id === req.userId);
    if (!hos || (hos.status !== 'approved' && !staff)) throw new AppError(404, 'Hospital not found');
    return { hos, staff };
}

// GET /api/hospitals/:id
const getHospital = async (req, res) => {
    const { hos, staff } = await visibleHospital(req);
    const settingsRes = await pool.query(
        `SELECT booking_enabled, allow_patient_cancel, cancel_cutoff_minutes, payment_mode, language
           FROM token_settings WHERE hospital_id = $1`,
        [hos.id]
    );
    const holidaysRes = await pool.query(
        `SELECT holiday_date::text AS holiday_date, title
           FROM hospital_holidays
          WHERE hospital_id = $1 AND holiday_date >= CURRENT_DATE
          ORDER BY holiday_date`,
        [hos.id]
    );
    const tokenSettings = settingsRes.rows[0] || {
        booking_enabled: true,
        allow_patient_cancel: true,
        cancel_cutoff_minutes: 60,
        payment_mode: 'pay_at_hospital',
        language: 'en',
    };
    const holidays = holidaysRes.rows.map((r) => r.holiday_date.slice(0, 10));

    if (staff) {
        const {
            manager_cnic_front_data: _cnicFrontData,
            manager_cnic_back_data: _cnicBackData,
            ...hospital
        } = hos;
        return res.json({
            success: true,
            hospital: { ...hospital, token_settings: tokenSettings, holidays },
        });
    }
    const { rows } = await pool.query(`SELECT ${PUBLIC_COLS} FROM hospitals h WHERE h.id = $1`, [hos.id]);
    res.json({
        success: true,
        hospital: { ...rows[0], token_settings: tokenSettings, holidays },
    });
};

// GET /api/hospitals/:id/departments
const listHospitalDepartments = async (req, res) => {
    const { hos } = await visibleHospital(req);
    const { rows } = await pool.query(
        `SELECT dep.id, dep.name, dep.description, dep.icon_key,
                (SELECT COUNT(*)::int FROM doctors d
                  WHERE d.department_id = dep.id AND ${BOOKABLE_DOCTOR_FILTER}) AS doctor_count
           FROM departments dep
          WHERE dep.hospital_id = $1
            AND dep.is_active
            AND COALESCE(dep.approval_status, 'approved') = 'approved'
          ORDER BY dep.name`,
        [hos.id]
    );
    res.json({ success: true, departments: rows });
};

// GET /api/hospitals/:id/doctors?department_id=&search=&date=
const listHospitalDoctors = async (req, res) => {
    const { hos } = await visibleHospital(req);
    const date = isDateStr(req.query.date) ? req.query.date : todayStr();
    const params = [hos.id, date];
    let extra = '';
    if (req.query.department_id) {
        params.push(parseInt(req.query.department_id, 10) || 0);
        extra += ` AND d.department_id = $${params.length}`;
    }
    if (req.query.search) {
        params.push(`%${req.query.search}%`);
        extra += ` AND (d.name ILIKE $${params.length} OR d.specialization ILIKE $${params.length} OR dep.name ILIKE $${params.length})`;
    }

    const { rows } = await pool.query(
        `SELECT d.id, d.hospital_id, d.department_id, dep.name AS department_name, d.name, d.gender, d.specialization, d.qualification,
                d.experience_years, d.fee, d.pmdc_number, d.about, d.photo_url, d.photo_base64,
                d.avg_consult_minutes, d.schedule_days, d.schedule_from, d.schedule_to,
                d.is_available, d.leave_status,
                COALESCE(array_to_string(d.schedule_days, ', ') || ' · ' || d.schedule_from || ' - ' || d.schedule_to, 'Mon-Sat · 09:00 - 17:00') AS availability_hours,
                d.room, d.daily_token_limit, COALESCE(c.last_number, 0)::int AS tokens_issued,
                GREATEST(d.daily_token_limit - COALESCE(c.last_number, 0), 0)::int AS tokens_left,
                $2::date::text AS availability_date,
                COALESCE((SELECT MAX(ds.advance_booking_days) FROM doctor_schedules ds WHERE ds.doctor_id = d.id AND ds.is_active = true), 7)::int AS advance_booking_days,
                COALESCE((SELECT MAX(ds.walkin_reserve) FROM doctor_schedules ds WHERE ds.doctor_id = d.id AND ds.is_active = true), 0)::int AS walkin_reserve,
                COALESCE((
                    SELECT json_agg(json_build_object(
                        'day_of_week', ds.day_of_week,
                        'shift_index', ds.shift_index,
                        'start_time', ds.start_time,
                        'end_time', ds.end_time,
                        'slot_minutes', ds.slot_minutes,
                        'total_tokens', ds.total_tokens
                    ) ORDER BY ds.shift_index)
                    FROM doctor_schedules ds
                    WHERE ds.doctor_id = d.id AND ds.is_active = true
                ), '[]'::json) AS schedules,
                COALESCE((
                    SELECT ARRAY(
                        SELECT dl.leave_date::text
                          FROM doctor_leaves dl
                         WHERE dl.doctor_id = d.id AND dl.leave_date >= CURRENT_DATE
                         ORDER BY dl.leave_date
                    )
                ), ARRAY[]::text[]) AS leave_dates
           FROM doctors d
           LEFT JOIN departments dep ON dep.id = d.department_id
           LEFT JOIN token_counters c ON c.doctor_id = d.id AND c.counter_date = $2::date
          WHERE d.hospital_id = $1
            AND ${BOOKABLE_DOCTOR_FILTER}
            AND COALESCE(dep.is_active, true)
            AND COALESCE(dep.approval_status, 'approved') = 'approved'
            ${extra}
          ORDER BY d.name`,
        params
    );
    res.json({ success: true, doctors: rows });
};

module.exports = { listHospitals, listCities, getHospital, listHospitalDepartments, listHospitalDoctors };
