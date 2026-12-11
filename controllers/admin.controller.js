const pool = require('../config/db');
const { sendApprovalEmail, sendRejectionEmail, sendSuspensionEmail } = require('../config/email');

// Fetch all hospitals with optional status filter and counts summary
exports.getHospitals = async (req, res) => {
    try {
        const { status, search } = req.query;
        const page = req.query.page === undefined ? 1 : Number(req.query.page);
        const pageSize = req.query.page_size === undefined
            ? 20
            : Number(req.query.page_size);
        const normalizedStatus = status && status !== 'all' ? status.toLowerCase() : null;
        const normalizedSearch = (search || '').trim();
        if (!Number.isInteger(page) || !Number.isInteger(pageSize) ||
            page < 1 || pageSize < 1 || pageSize > 50 || normalizedSearch.length > 100 ||
            (normalizedStatus && !['pending', 'approved', 'rejected', 'suspended'].includes(normalizedStatus))) {
            return res.status(400).json({ success: false, message: 'Invalid hospital search or pagination parameters' });
        }

        // 1. Fetch count summary for pending, approved, and suspended
        const countsQuery = `
            SELECT 
                COUNT(*) FILTER (WHERE status = 'pending') AS pending_count,
                COUNT(*) FILTER (WHERE status = 'approved') AS approved_count,
                COUNT(*) FILTER (WHERE status = 'suspended') AS suspended_count,
                COUNT(*) FILTER (WHERE status = 'rejected') AS rejected_count
            FROM hospitals
        `;
        const countsResult = await pool.query(countsQuery);

        // 2. Query hospitals with manager details
        let query = `
            SELECT 
                h.id,
                h.name,
                h.address,
                h.city,
                h.phone,
                h.email,
                h.status,
                h.hospital_type AS type,
                h.opd_timings,
                h.rejection_reason AS rejection_note,
                h.license_doc_name,
                h.license_doc_size,
                h.document_name,
                h.document_type,
                h.certificate_doc_name,
                h.certificate_doc_size,
                h.logo_name,
                (h.document_data IS NOT NULL) AS has_document,
                (h.certificate_data IS NOT NULL) AS has_certificate,
                (h.logo_data IS NOT NULL) AS has_logo,
                h.manager_cnic_front_name,
                h.manager_cnic_front_size,
                (h.manager_cnic_front_data IS NOT NULL) AS has_manager_cnic_front,
                h.manager_cnic_back_name,
                h.manager_cnic_back_size,
                (h.manager_cnic_back_data IS NOT NULL) AS has_manager_cnic_back,
                h.created_at,
                u.name AS manager_name,
                u.email AS manager_email
            FROM hospitals h
            LEFT JOIN users u ON h.manager_id = u.id
        `;
        const params = [];
        const filters = [];

        if (normalizedStatus) {
            params.push(normalizedStatus);
            filters.push(`h.status = $${params.length}`);
        }
        if (normalizedSearch) {
            params.push(`%${normalizedSearch}%`);
            filters.push(`(
                h.name ILIKE $${params.length}
                OR COALESCE(h.city, '') ILIKE $${params.length}
                OR COALESCE(u.name, '') ILIKE $${params.length}
                OR COALESCE(u.email, '') ILIKE $${params.length}
            )`);
        }
        const countQuery = `
            SELECT COUNT(*)::int AS total
            FROM hospitals h
            LEFT JOIN users u ON h.manager_id = u.id
            ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}
        `;
        const totalResult = await pool.query(countQuery, params);

        if (filters.length) {
            query += ` WHERE ${filters.join(' AND ')}`;
        }
        const limitParam = params.length + 1;
        const offsetParam = params.length + 2;
        params.push(pageSize, (page - 1) * pageSize);
        query += ` ORDER BY h.created_at DESC LIMIT $${limitParam} OFFSET $${offsetParam}`;

        const result = await pool.query(query, params);
        const total = totalResult.rows[0].total;

        return res.status(200).json({
            success: true,
            counts: {
                pending: parseInt(countsResult.rows[0].pending_count) || 0,
                approved: parseInt(countsResult.rows[0].approved_count) || 0,
                suspended: parseInt(countsResult.rows[0].suspended_count) || 0,
                rejected: parseInt(countsResult.rows[0].rejected_count) || 0
            },
            data: result.rows,
            pagination: {
                page,
                page_size: pageSize,
                total,
                pages: Math.ceil(total / pageSize),
            },
        });
    } catch (error) {
        console.error('Error fetching hospitals:', error);
        return res.status(500).json({
            success: false,
            message: 'Internal server error while fetching hospitals'
        });
    }
};

// Fetch single hospital details by ID
exports.getHospitalById = async (req, res) => {
    try {
        const { id } = req.params;

        const query = `
            SELECT 
                h.id,
                h.name,
                h.address,
                h.city,
                h.phone,
                h.email,
                h.status,
                h.hospital_type AS type,
                h.opd_timings,
                h.rejection_reason AS rejection_note,
                h.license_doc_name,
                h.license_doc_size,
                h.document_name,
                h.document_type,
                h.certificate_doc_name,
                h.certificate_doc_size,
                h.logo_name,
                (h.document_data IS NOT NULL) AS has_document,
                (h.certificate_data IS NOT NULL) AS has_certificate,
                (h.logo_data IS NOT NULL) AS has_logo,
                h.manager_cnic_front_name,
                h.manager_cnic_front_size,
                (h.manager_cnic_front_data IS NOT NULL) AS has_manager_cnic_front,
                h.manager_cnic_back_name,
                h.manager_cnic_back_size,
                (h.manager_cnic_back_data IS NOT NULL) AS has_manager_cnic_back,
                h.created_at,
                u.name AS manager_name,
                u.email AS manager_email
            FROM hospitals h
            LEFT JOIN users u ON h.manager_id = u.id
            WHERE h.id = $1
        `;

        const result = await pool.query(query, [id]);

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Hospital not found'
            });
        }

        return res.status(200).json({
            success: true,
            data: result.rows[0]
        });
    } catch (error) {
        console.error('Error fetching hospital details:', error);
        return res.status(500).json({
            success: false,
            message: 'Internal server error'
        });
    }
};

exports.getAuditLog = async (req, res) => {
    try {
        const page = req.query.page === undefined ? 1 : Number(req.query.page);
        const pageSize = req.query.page_size === undefined
            ? 25
            : Number(req.query.page_size);
        if (!Number.isInteger(page) || !Number.isInteger(pageSize) ||
            page < 1 || pageSize < 1 || pageSize > 50) {
            return res.status(400).json({ success: false, message: 'Invalid audit pagination parameters' });
        }

        const countResult = await pool.query('SELECT COUNT(*)::int AS total FROM admin_audit_log');
        const result = await pool.query(
            `SELECT
                a.id, a.action, a.resource_type, a.resource_id, a.details, a.created_at,
                u.name AS admin_name, u.email AS admin_email
             FROM admin_audit_log a
             LEFT JOIN users u ON u.id = a.admin_user_id
             ORDER BY a.created_at DESC, a.id DESC
             LIMIT $1 OFFSET $2`,
            [pageSize, (page - 1) * pageSize],
        );
        const total = countResult.rows[0].total;

        return res.status(200).json({
            success: true,
            data: result.rows,
            pagination: { page, page_size: pageSize, total, pages: Math.ceil(total / pageSize) },
        });
    } catch (error) {
        console.error('Error fetching admin audit log:', error);
        return res.status(500).json({ success: false, message: 'Could not load admin activity' });
    }
};

// Serve manager CNIC images only through the authenticated admin router.
exports.getManagerCnicImage = async (req, res) => {
    const hospitalId = Number.parseInt(req.params.id, 10);
    const side = req.params.side;
    if (!Number.isInteger(hospitalId) || hospitalId < 1 || !['front', 'back'].includes(side)) {
        return res.status(400).json({ success: false, message: 'Invalid hospital ID or CNIC side' });
    }

    const columns = side === 'front'
        ? { data: 'manager_cnic_front_data', type: 'manager_cnic_front_type' }
        : { data: 'manager_cnic_back_data', type: 'manager_cnic_back_type' };

    try {
        const result = await pool.query(
            `SELECT ${columns.data} AS image_data, ${columns.type} AS image_type
             FROM hospitals WHERE id = $1`,
            [hospitalId],
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Hospital not found' });
        }

        const image = result.rows[0];
        if (!image.image_data) {
            return res.status(404).json({ success: false, message: 'CNIC image not found' });
        }
        if (!['image/png', 'image/jpeg'].includes(image.image_type)) {
            return res.status(415).json({ success: false, message: 'Unsupported CNIC image format' });
        }

        res.setHeader('Content-Type', image.image_type);
        res.setHeader('Content-Disposition', 'inline');
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        return res.send(image.image_data);
    } catch (error) {
        console.error('Error fetching manager CNIC image:', error);
        return res.status(500).json({ success: false, message: 'Server error fetching CNIC image' });
    }
};

// Approve a hospital registration
exports.approveHospital = async (req, res) => {
    try {
        const { id } = req.params;

        const result = await pool.query(
            `WITH updated AS (
                UPDATE hospitals
                SET status = 'approved', updated_at = NOW()
                WHERE id = $1
                RETURNING id, name, manager_id, manager_name, manager_email, status
             ),
             logged AS (
                INSERT INTO admin_audit_log
                    (admin_user_id, action, resource_type, resource_id, details)
                SELECT $2, 'hospital.approved', 'hospital', id,
                       jsonb_build_object('hospital_name', name)
                FROM updated
             )
             SELECT * FROM updated`,
            [id, req.userId],
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Hospital not found'
            });
        }

        const hospital = result.rows[0];

        // Always send email to the registered user's login email (users table)
        let managerEmail = null;
        let managerName = hospital.manager_name || 'Manager';

        if (hospital.manager_id) {
            const userRes = await pool.query('SELECT name, email FROM users WHERE id = $1', [hospital.manager_id]);
            if (userRes.rows[0] && userRes.rows[0].email) {
                managerEmail = userRes.rows[0].email;
                managerName = userRes.rows[0].name || managerName;
            }
        }
        if (!managerEmail) {
            managerEmail = hospital.manager_email;
        }

        if (managerEmail) {
            try {
                await sendApprovalEmail(managerEmail.trim(), hospital.name, managerName);
                console.log(`Approval email successfully sent to ${managerEmail}`);
            } catch (err) {
                console.error('Error sending approval email:', err.message);
            }
        }

        return res.status(200).json({
            success: true,
            message: 'Hospital approved successfully',
            data: hospital
        });
    } catch (error) {
        console.error('Error approving hospital:', error);
        return res.status(500).json({
            success: false,
            message: 'Internal server error'
        });
    }
};

// Reject a hospital registration with an optional reason
exports.rejectHospital = async (req, res) => {
    try {
        const { id } = req.params;
        const { rejectionNote } = req.body || {};
        const reason = (rejectionNote || '').trim();
        if (!reason) {
            return res.status(400).json({
                success: false,
                message: 'A rejection reason is required',
            });
        }

        const result = await pool.query(
            `WITH updated AS (
                UPDATE hospitals
                SET status = 'rejected', rejection_reason = $1, updated_at = NOW()
                WHERE id = $2
                RETURNING id, name, manager_id, manager_name, manager_email, status
             ),
             logged AS (
                INSERT INTO admin_audit_log
                    (admin_user_id, action, resource_type, resource_id, details)
                SELECT $3, 'hospital.rejected', 'hospital', id,
                       jsonb_build_object('hospital_name', name, 'reason', $1::text)
                FROM updated
             )
             SELECT * FROM updated`,
            [reason, id, req.userId],
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Hospital not found'
            });
        }

        const hospital = result.rows[0];

        // Always send email to the registered user's login email (users table)
        let managerEmail = null;
        let managerName = hospital.manager_name || 'Manager';

        if (hospital.manager_id) {
            const userRes = await pool.query('SELECT name, email FROM users WHERE id = $1', [hospital.manager_id]);
            if (userRes.rows[0] && userRes.rows[0].email) {
                managerEmail = userRes.rows[0].email;
                managerName = userRes.rows[0].name || managerName;
            }
        }
        if (!managerEmail) {
            managerEmail = hospital.manager_email;
        }

        if (managerEmail) {
            try {
                await sendRejectionEmail(managerEmail.trim(), hospital.name, managerName, reason);
                console.log(`Rejection email successfully sent to ${managerEmail}`);
            } catch (err) {
                console.error('Error sending rejection email:', err.message);
            }
        }

        return res.status(200).json({
            success: true,
            message: 'Hospital registration rejected',
            data: hospital
        });
    } catch (error) {
        console.error('Error rejecting hospital:', error);
        return res.status(500).json({
            success: false,
            message: 'Internal server error'
        });
    }
};

// Suspend an approved hospital
exports.suspendHospital = async (req, res) => {
    try {
        const { id } = req.params;
        const { reason } = req.body || {};
        const suspensionReason =
            typeof reason === 'string' ? reason.trim() : '';
        if (!suspensionReason) {
            return res.status(400).json({
                success: false,
                message: 'A suspension reason is required',
            });
        }

        const result = await pool.query(
            `WITH updated AS (
                UPDATE hospitals
                SET status = 'suspended', updated_at = NOW()
                WHERE id = $1
                RETURNING id, name, manager_id, manager_name, manager_email, status
             ),
             logged AS (
                INSERT INTO admin_audit_log
                    (admin_user_id, action, resource_type, resource_id, details)
                SELECT $3, 'hospital.suspended', 'hospital', id,
                       jsonb_build_object('hospital_name', name, 'reason', $2::text)
                FROM updated
             )
             SELECT * FROM updated`,
            [id, suspensionReason, req.userId],
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Hospital not found'
            });
        }

        const hospital = result.rows[0];

        // Always send email to the registered user's login email (users table)
        let managerEmail = null;
        let managerName = hospital.manager_name || 'Manager';

        if (hospital.manager_id) {
            const userRes = await pool.query('SELECT name, email FROM users WHERE id = $1', [hospital.manager_id]);
            if (userRes.rows[0] && userRes.rows[0].email) {
                managerEmail = userRes.rows[0].email;
                managerName = userRes.rows[0].name || managerName;
            }
        }
        if (!managerEmail) {
            managerEmail = hospital.manager_email;
        }

        if (managerEmail) {
            try {
                await sendSuspensionEmail(
                    managerEmail.trim(),
                    hospital.name,
                    managerName,
                    suspensionReason,
                );
                console.log(`Suspension email successfully sent to ${managerEmail}`);
            } catch (err) {
                console.error('Error sending suspension email:', err.message);
            }
        }

        return res.status(200).json({
            success: true,
            message: 'Hospital suspended successfully',
            data: hospital
        });
    } catch (error) {
        console.error('Error suspending hospital:', error);
        return res.status(500).json({
            success: false,
            message: 'Internal server error'
        });
    }
};

// Fetch overall platform statistics
exports.getPlatformStats = async (req, res) => {
    try {
        const periodDays = req.query.days === undefined ? 7 : Number(req.query.days);
        if (![1, 7, 30].includes(periodDays)) {
            return res.status(400).json({ success: false, message: 'Choose a report period of 1, 7, or 30 days' });
        }

        const totalHospitals = await pool.query(`SELECT COUNT(*) FROM hospitals WHERE status = 'approved'`);
        const totalPatients = await pool.query(`SELECT COUNT(*) FROM users WHERE role = 'patient'`);
        const totalTokensToday = await pool.query(`
            SELECT COUNT(*) FROM tokens 
            WHERE booking_date = CURRENT_DATE
        `);
        const activeQueues = await pool.query(`
            SELECT COUNT(DISTINCT doctor_id) FROM tokens 
            WHERE booking_date = CURRENT_DATE AND status IN ('waiting', 'serving')
        `);
        const periodTokens = await pool.query(
            `SELECT
                COUNT(*)::int AS issued,
                COUNT(*) FILTER (WHERE status = 'done')::int AS completed
             FROM tokens
             WHERE booking_date >= CURRENT_DATE - ($1::int - 1)
               AND booking_date <= CURRENT_DATE`,
            [periodDays],
        );

        const tokensPerHospital = await pool.query(
            `SELECT h.name, COUNT(t.id)::int AS token_count
             FROM hospitals h
             LEFT JOIN tokens t
               ON h.id = t.hospital_id
              AND t.booking_date >= CURRENT_DATE - ($1::int - 1)
              AND t.booking_date <= CURRENT_DATE
             WHERE h.status = 'approved'
             GROUP BY h.id, h.name
             ORDER BY token_count DESC
             LIMIT 5`,
            [periodDays],
        );
        const dailyTokens = await pool.query(
            `SELECT
                report_days.report_day::date::text AS report_date,
                COUNT(t.id)::int AS issued,
                COUNT(t.id) FILTER (WHERE t.status = 'done')::int AS completed
             FROM generate_series(
                CURRENT_DATE - ($1::int - 1),
                CURRENT_DATE,
                INTERVAL '1 day'
             ) AS report_days(report_day)
             LEFT JOIN tokens t ON t.booking_date = report_days.report_day::date
             GROUP BY report_days.report_day
             ORDER BY report_days.report_day`,
            [periodDays],
        );

        return res.status(200).json({
            success: true,
            data: {
                totalHospitals: parseInt(totalHospitals.rows[0].count) || 0,
                totalPatients: parseInt(totalPatients.rows[0].count) || 0,
                tokensToday: parseInt(totalTokensToday.rows[0].count) || 0,
                activeQueues: parseInt(activeQueues.rows[0].count) || 0,
                periodDays,
                tokensInPeriod: periodTokens.rows[0].issued,
                completedInPeriod: periodTokens.rows[0].completed,
                tokensPerHospital: tokensPerHospital.rows,
                dailyTokens: dailyTokens.rows,
            }
        });
    } catch (error) {
        console.error('Error fetching platform stats:', error);
        return res.status(500).json({
            success: false,
            message: 'Internal server error'
        });
    }
};

// Permanently delete a hospital (suspended or rejected or any)
exports.deleteHospital = async (req, res) => {
    const client = await pool.connect();
    try {
        const { id } = req.params;

        await client.query('BEGIN');

        // Check if hospital exists
        const checkRes = await client.query('SELECT id, name, manager_id FROM hospitals WHERE id = $1', [id]);
        if (checkRes.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({
                success: false,
                message: 'Hospital not found'
            });
        }
        const hospital = checkRes.rows[0];

        await client.query(
            `INSERT INTO admin_audit_log
                (admin_user_id, action, resource_type, resource_id, details)
             VALUES ($1, 'hospital.deleted', 'hospital', $2, $3::jsonb)`,
            [req.userId, id, JSON.stringify({ hospital_name: hospital.name })],
        );

        // 1. Unlink hospital from any users
        await client.query('UPDATE users SET hospital_id = NULL WHERE hospital_id = $1', [id]);

        // 2. Delete tokens referencing this hospital
        await client.query('DELETE FROM tokens WHERE hospital_id = $1', [id]);

        // 3. Delete hospital (cascades to departments, doctors, token_counters)
        await client.query('DELETE FROM hospitals WHERE id = $1', [id]);

        await client.query('COMMIT');

        return res.status(200).json({
            success: true,
            message: `Hospital "${hospital.name}" permanently deleted successfully`,
            data: { id: hospital.id }
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error deleting hospital:', error);
        return res.status(500).json({
            success: false,
            message: 'Internal server error while deleting hospital'
        });
    } finally {
        client.release();
    }
};

// Fetch platform hospital managers with optional status & search filter
exports.getManagers = async (req, res) => {
    try {
        const { status, search } = req.query;
        const page = req.query.page === undefined ? 1 : Number(req.query.page);
        const pageSize = req.query.page_size === undefined
            ? 20
            : Number(req.query.page_size);
        if (!Number.isInteger(page) || !Number.isInteger(pageSize) ||
            page < 1 || pageSize < 1 || pageSize > 50 ||
            (search || '').trim().length > 100) {
            return res.status(400).json({ success: false, message: 'Invalid manager pagination parameters' });
        }

        const params = [];
        const filters = [`u.role = 'manager'`];
        if (status && status !== 'all') {
            if (!['approved', 'pending', 'rejected', 'suspended'].includes(status.toLowerCase())) {
                return res.status(400).json({ success: false, message: 'Invalid manager status filter' });
            }
            params.push(status.toLowerCase());
            filters.push(`LOWER(h.status) = $${params.length}`);
        }
        if (search && search.trim().length > 0) {
            params.push(`%${search.trim()}%`);
            filters.push(`(
                u.name ILIKE $${params.length}
                OR u.email ILIKE $${params.length}
                OR COALESCE(u.phone, '') ILIKE $${params.length}
                OR COALESCE(h.name, '') ILIKE $${params.length}
            )`);
        }

        const fromWhere = `
            FROM users u
            LEFT JOIN LATERAL (
                SELECT h.id, h.name, h.status
                FROM hospitals h
                WHERE h.id = u.hospital_id OR h.manager_id = u.id
                ORDER BY (h.manager_id = u.id) DESC, h.id DESC
                LIMIT 1
            ) h ON true
            WHERE ${filters.join(' AND ')}
        `;
        const totalResult = await pool.query(
            `SELECT COUNT(*)::int AS total ${fromWhere}`,
            params,
        );
        const query = `
            SELECT
                u.id,
                u.name,
                u.email,
                u.phone,
                u.role,
                u.created_at,
                h.id AS hospital_id,
                h.name AS hospital_name,
                h.status AS hospital_status
            ${fromWhere}
            ORDER BY u.created_at DESC
            LIMIT $${params.length + 1} OFFSET $${params.length + 2}
        `;
        const result = await pool.query(query, [
            ...params,
            pageSize,
            (page - 1) * pageSize,
        ]);
        const total = totalResult.rows[0].total;

        return res.status(200).json({
            success: true,
            count: total,
            data: result.rows,
            pagination: {
                page,
                page_size: pageSize,
                total,
                pages: Math.ceil(total / pageSize),
            },
        });
    } catch (error) {
        console.error('Error fetching managers:', error);
        return res.status(500).json({
            success: false,
            message: 'Internal server error while fetching managers'
        });
    }
};

// Alias for backwards compatibility
exports.getUsers = exports.getManagers;