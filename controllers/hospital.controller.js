
const pool = require('../config/db');
const { notifyUser } = require('../services/notify');
const { HOSPITAL_MESSAGES } = require('./admin.controller');
const { decodeManagerCnicImage } = require('../utils/manager-cnic');

const HOSPITAL_RESPONSE_COLUMNS = `
    id, name, hospital_type, address, city, phone, email, opd_timings, logo_url,
    facilities, description, setup_completed,
    status, manager_id, manager_name, manager_email, manager_phone, manager_designation,
    license_doc_name, license_doc_size, license_doc_url,
    certificate_doc_name, certificate_doc_size, certificate_doc_url,
    logo_name, document_name, document_type, certificate_data_type,
    manager_cnic_front_name, manager_cnic_front_size, manager_cnic_front_type,
    manager_cnic_back_name, manager_cnic_back_size, manager_cnic_back_type,
    rejection_reason, suspension_reason, created_at, updated_at
`;
// Register a hospital for the authenticated manager.
const registerHospital = async (req, res) => {
    try {
        const {
            name,
            hospital_type,
            address,
            city,
            phone,
            email,
            opd_timings,
            logo_url,
            manager_name,
            manager_email,
            manager_phone,
            manager_designation,
            // License document (file 1) stored in document_data column
            license_doc_name,
            license_doc_size,
            license_doc_url,
            document_base64,
            document_name,
            document_type,
            // Registration certificate (file 2) stored in certificate_data column
            certificate_doc_name,
            certificate_doc_size,
            certificate_doc_url,
            certificate_base64,
            certificate_data_type,
            // Hospital logo (file 3) stored in logo_data column
            logo_base64,
            logo_name,
            manager_cnic_front_base64,
            manager_cnic_front_name,
            manager_cnic_front_size,
            manager_cnic_front_type,
            manager_cnic_back_base64,
            manager_cnic_back_name,
            manager_cnic_back_size,
            manager_cnic_back_type,
        } = req.body;

        // Required fields validation
        if (!name || !city || !manager_name || !manager_email) {
            return res.status(400).json({
                success: false,
                message: 'Hospital name, city, manager name, and manager email are required',
            });
        }

        const managerId = req.userId;
        const manager = await pool.query(
            `SELECT id, name, email, phone, role FROM users WHERE id = $1 AND is_verified = true`,
            [managerId]
        );
        if (!manager.rows[0] || manager.rows[0].role !== 'manager') {
            return res.status(403).json({ success: false, message: 'A verified manager account is required' });
        }

        const existing = await pool.query(
            `SELECT id, status FROM hospitals WHERE manager_id = $1 LIMIT 1`, [managerId]
        );
        if (existing.rows[0]) {
            if (existing.rows[0].status === 'rejected') {
                return resubmitHospital(req, res);
            }
            return res.status(409).json({
                success: false,
                message: 'You already have a hospital registration.',
                hospital_id: existing.rows[0].id,
                status: existing.rows[0].status,
            });
        }

        // Convert base64 strings to binary buffers for BYTEA storage
        const logoBuffer = logo_base64 ? Buffer.from(logo_base64, 'base64') : null;
        const docBuffer = document_base64 ? Buffer.from(document_base64, 'base64') : null;
        const certBuffer = certificate_base64 ? Buffer.from(certificate_base64, 'base64') : null;
        const managerCnicFrontBuffer = decodeManagerCnicImage(
            manager_cnic_front_base64, manager_cnic_front_type, 'CNIC front',
        );
        const managerCnicBackBuffer = decodeManagerCnicImage(
            manager_cnic_back_base64, manager_cnic_back_type, 'CNIC back',
        );

        const inserted = await pool.query(
            `INSERT INTO hospitals (
                name,
                hospital_type,
                address,
                city,
                phone,
                email,
                opd_timings,
                logo_url,
                status,
                manager_id,
                manager_name,
                manager_email,
                manager_phone,
                manager_designation,
                license_doc_name,
                license_doc_size,
                license_doc_url,
                certificate_doc_name,
                certificate_doc_size,
                certificate_doc_url,
                logo_data,
                logo_name,
                document_data,
                document_name,
                document_type,
                certificate_data,
                certificate_data_type,
                manager_cnic_front_data,
                manager_cnic_front_name,
                manager_cnic_front_size,
                manager_cnic_front_type,
                manager_cnic_back_data,
                manager_cnic_back_name,
                manager_cnic_back_size,
                manager_cnic_back_type
            )
            VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8,
                'pending',
                $9,
                $10, $11, $12, $13, $14, $15, $16, $17, $18, $19,
                $20, $21, $22, $23, $24, $25, $26,
                $27, $28, $29, $30, $31, $32, $33, $34
            )
            RETURNING ${HOSPITAL_RESPONSE_COLUMNS}`,
            [
                name,
                hospital_type || 'Private',
                address || null,
                city,
                phone || manager_phone || null,
                email || manager_email || null,
                opd_timings || '9:00 AM - 8:00 PM',
                logo_url || null,
                managerId,
                manager_name || manager.rows[0].name,
                manager.rows[0].email || manager_email,
                manager_phone || manager.rows[0].phone || null,
                manager_designation || 'Medical Superintendent',
                license_doc_name || document_name || null,
                license_doc_size || null,
                license_doc_url || null,
                certificate_doc_name || null,
                certificate_doc_size || null,
                certificate_doc_url || null,
                logoBuffer,
                logo_name || null,
                docBuffer,
                document_name || license_doc_name || null,
                document_type || 'application/pdf',
                certBuffer,
                certificate_data_type || 'application/pdf',
                managerCnicFrontBuffer,
                managerCnicFrontBuffer ? manager_cnic_front_name || null : null,
                managerCnicFrontBuffer ? manager_cnic_front_size || null : null,
                managerCnicFrontBuffer ? manager_cnic_front_type : null,
                managerCnicBackBuffer,
                managerCnicBackBuffer ? manager_cnic_back_name || null : null,
                managerCnicBackBuffer ? manager_cnic_back_size || null : null,
                managerCnicBackBuffer ? manager_cnic_back_type : null,
            ]
        );

        const hospital = inserted.rows[0];

        return res.status(201).json({
            success: true,
            message: 'Hospital registration submitted for approval',
            hospital,
        });

    } catch (error) {
        if (error.statusCode === 400) {
            return res.status(400).json({ success: false, message: error.message });
        }
        console.error('Register hospital error:', error);

        return res.status(500).json({
            success: false,
            message: 'Server error during hospital registration',
        });
    }
};


// Resubmit a rejected hospital registration
// This endpoint is for an authenticated manager.
async function resubmitHospital(req, res) {
    try {
        const managerId = req.userId;

        const existing = await pool.query(
            'SELECT * FROM hospitals WHERE manager_id = $1 LIMIT 1',
            [managerId]
        );

        if (existing.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Hospital registration not found',
            });
        }

        const current = existing.rows[0];

        if (current.status !== 'rejected') {
            return res.status(409).json({
                success: false,
                message: `A ${current.status} hospital cannot be resubmitted`,
            });
        }

        const {
            name,
            hospital_type,
            address,
            city,
            phone,
            email,
            opd_timings,
            logo_url,
            manager_name,
            manager_email,
            manager_phone,
            manager_designation,
            license_doc_name,
            license_doc_size,
            license_doc_url,
            document_base64,
            document_name,
            document_type,
            certificate_doc_name,
            certificate_doc_size,
            certificate_doc_url,
            certificate_base64,
            certificate_data_type,
            logo_base64,
            logo_name,
            manager_cnic_front_base64,
            manager_cnic_front_name,
            manager_cnic_front_size,
            manager_cnic_front_type,
            manager_cnic_back_base64,
            manager_cnic_back_name,
            manager_cnic_back_size,
            manager_cnic_back_type,
        } = req.body;

        const logoBuffer = logo_base64 ? Buffer.from(logo_base64, 'base64') : null;
        const docBuffer = document_base64 ? Buffer.from(document_base64, 'base64') : null;
        const certBuffer = certificate_base64 ? Buffer.from(certificate_base64, 'base64') : null;
        const managerCnicFrontBuffer = decodeManagerCnicImage(
            manager_cnic_front_base64, manager_cnic_front_type, 'CNIC front',
        );
        const managerCnicBackBuffer = decodeManagerCnicImage(
            manager_cnic_back_base64, manager_cnic_back_type, 'CNIC back',
        );

        const updated = await pool.query(
            `UPDATE hospitals
             SET name = $1,
                 hospital_type = $2,
                 address = $3,
                 city = $4,
                 phone = $5,
                 email = $6,
                 opd_timings = $7,
                 logo_url = $8,
                 manager_name = $9,
                 manager_email = $10,
                 manager_phone = $11,
                 manager_designation = $12,
                 license_doc_name = $13,
                 license_doc_size = $14,
                 license_doc_url = $15,
                 certificate_doc_name = $16,
                 certificate_doc_size = $17,
                 certificate_doc_url = $18,
                 logo_data = COALESCE($19, logo_data),
                 logo_name = COALESCE($20, logo_name),
                 document_data = COALESCE($21, document_data),
                 document_name = COALESCE($22, document_name),
                 document_type = COALESCE($23, document_type),
                 certificate_data = COALESCE($24, certificate_data),
                 certificate_data_type = COALESCE($25, certificate_data_type),
                 manager_cnic_front_data = COALESCE($27, manager_cnic_front_data),
                 manager_cnic_front_name = CASE WHEN $27 IS NOT NULL THEN $28 ELSE manager_cnic_front_name END,
                 manager_cnic_front_size = CASE WHEN $27 IS NOT NULL THEN $29 ELSE manager_cnic_front_size END,
                 manager_cnic_front_type = CASE WHEN $27 IS NOT NULL THEN $30 ELSE manager_cnic_front_type END,
                 manager_cnic_back_data = COALESCE($31, manager_cnic_back_data),
                 manager_cnic_back_name = CASE WHEN $31 IS NOT NULL THEN $32 ELSE manager_cnic_back_name END,
                 manager_cnic_back_size = CASE WHEN $31 IS NOT NULL THEN $33 ELSE manager_cnic_back_size END,
                 manager_cnic_back_type = CASE WHEN $31 IS NOT NULL THEN $34 ELSE manager_cnic_back_type END,
                 status = 'pending',
                 rejection_reason = NULL,
                 updated_at = NOW()
             WHERE id = $26
             RETURNING ${HOSPITAL_RESPONSE_COLUMNS}`,
            [
                name ?? current.name,
                hospital_type ?? current.hospital_type,
                address ?? current.address,
                city ?? current.city,
                phone ?? current.phone,
                email ?? current.email,
                opd_timings ?? current.opd_timings,
                logo_url ?? current.logo_url,
                manager_name ?? current.manager_name,
                manager_email ?? current.manager_email,
                manager_phone ?? current.manager_phone,
                manager_designation ?? current.manager_designation,
                license_doc_name ?? document_name ?? current.license_doc_name,
                license_doc_size ?? current.license_doc_size,
                license_doc_url ?? current.license_doc_url,
                certificate_doc_name ?? current.certificate_doc_name,
                certificate_doc_size ?? current.certificate_doc_size,
                certificate_doc_url ?? current.certificate_doc_url,
                logoBuffer,
                logo_name ?? current.logo_name,
                docBuffer,
                document_name ?? license_doc_name ?? current.document_name,
                document_type ?? current.document_type,
                certBuffer,
                certificate_data_type ?? current.certificate_data_type,
                current.id,
                managerCnicFrontBuffer,
                managerCnicFrontBuffer ? manager_cnic_front_name || null : null,
                managerCnicFrontBuffer ? manager_cnic_front_size || null : null,
                managerCnicFrontBuffer ? manager_cnic_front_type : null,
                managerCnicBackBuffer,
                managerCnicBackBuffer ? manager_cnic_back_name || null : null,
                managerCnicBackBuffer ? manager_cnic_back_size || null : null,
                managerCnicBackBuffer ? manager_cnic_back_type : null,
            ]
        );

        return res.json({
            success: true,
            message: 'Hospital registration resubmitted for approval',
            hospital: updated.rows[0],
        });

    } catch (error) {
        if (error.statusCode === 400) {
            return res.status(400).json({ success: false, message: error.message });
        }
        console.error('Resubmit hospital error:', error);

        return res.status(500).json({
            success: false,
            message: 'Server error while resubmitting registration',
        });
    }
};


// Get the authenticated manager's hospital
const getMyHospital = async (req, res) => {
    try {
        const managerId = req.userId;

        const result = await pool.query(
            `SELECT ${HOSPITAL_RESPONSE_COLUMNS}
             FROM hospitals WHERE manager_id = $1 LIMIT 1`,
            [managerId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'No hospital registered for this manager',
            });
        }

        return res.json({
            success: true,
            hospital: result.rows[0],
        });

    } catch (error) {
        console.error('Get my hospital error:', error);

        return res.status(500).json({
            success: false,
            message: 'Server error fetching hospital',
        });
    }
};


// Update hospital status (admin: approved, rejected, suspended, pending)
const updateHospitalStatus = async (req, res) => {
    try {
        if (req.userRole !== 'admin') {
            return res.status(403).json({
                success: false,
                message: 'Admin access required',
            });
        }

        const { id } = req.params;
        const { status, rejection_reason, suspension_reason } = req.body;

        if (!['pending', 'approved', 'rejected', 'suspended'].includes(status)) {
            return res.status(400).json({
                success: false,
                message: 'Invalid hospital status',
            });
        }

        const result = await pool.query(
            `WITH updated AS (
                UPDATE hospitals
                SET status = $1,
                    rejection_reason = $2,
                    suspension_reason = $3,
                    updated_at = NOW()
                WHERE id = $4
                RETURNING ${HOSPITAL_RESPONSE_COLUMNS}
             ),
             logged AS (
                INSERT INTO admin_audit_log
                    (admin_user_id, action, resource_type, resource_id, details)
                SELECT $5, 'hospital.status_updated', 'hospital', id,
                       jsonb_build_object(
                           'hospital_name', name,
                           'status', status,
                           'reason', COALESCE(rejection_reason, suspension_reason)
                       )
                FROM updated
             )
             SELECT * FROM updated`,
            [
                status,
                status === 'rejected'
                    ? (rejection_reason || 'Please review your documents and resubmit.')
                    : null,
                status === 'suspended'
                    ? (suspension_reason || 'Temporarily suspended by Turnly admin.')
                    : null,
                id,
                req.userId,
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Hospital not found',
            });
        }

        // Notify the manager if an account is linked to this hospital.
        const updatedHospital = result.rows[0];

        if (HOSPITAL_MESSAGES[status] && updatedHospital.manager_id) {
            await notifyUser(
                updatedHospital.manager_id,
                HOSPITAL_MESSAGES[status](updatedHospital)
            );
        }

        return res.json({
            success: true,
            message: `Hospital status updated to ${status}`,
            hospital: updatedHospital,
        });

    } catch (error) {
        console.error('Update hospital status error:', error);

        return res.status(500).json({
            success: false,
            message: 'Server error updating hospital status',
        });
    }
};


// Edit details of the manager's own hospital
const updateMyHospital = async (req, res) => {
    try {
        const b = req.body || {};

        const lat = b.latitude !== undefined && b.latitude !== null
            ? Number(b.latitude)
            : null;

        const lng = b.longitude !== undefined && b.longitude !== null
            ? Number(b.longitude)
            : null;

        if (
            (lat !== null && (!Number.isFinite(lat) || lat < -90 || lat > 90)) ||
            (lng !== null && (!Number.isFinite(lng) || lng < -180 || lng > 180))
        ) {
            return res.status(400).json({
                success: false,
                message: 'Invalid latitude / longitude',
            });
        }

        const logoBuffer = b.logo_base64 ? Buffer.from(b.logo_base64, 'base64') : null;
        const facilitiesArr = Array.isArray(b.facilities)
            ? b.facilities.map((x) => String(x).trim()).filter(Boolean)
            : null;

        const result = await pool.query(
            `UPDATE hospitals SET
                name = COALESCE($1, name),
                city = COALESCE($2, city),
                phone = COALESCE($3, phone),
                emergency_phone = COALESCE($4, emergency_phone),
                email = COALESCE($5, email),
                address = COALESCE($6, address),
                opd_timings = COALESCE($7, opd_timings),
                logo_url = COALESCE($8, logo_url),
                logo_data = COALESCE($9, logo_data),
                logo_name = COALESCE($10, logo_name),
                facilities = COALESCE($11::text[], facilities),
                description = COALESCE($12, description),
                setup_completed = COALESCE($13, setup_completed),
                latitude = COALESCE($14, latitude),
                longitude = COALESCE($15, longitude),
                updated_at = NOW()
             WHERE id = $16
             RETURNING *`,
            [
                b.name ? String(b.name).trim() : null,
                b.city ? String(b.city).trim() : null,
                b.phone ?? null,
                b.emergency_phone ?? null,
                b.email ?? null,
                b.address ?? null,
                b.opd_timings ?? null,
                b.logo_url ?? null,
                logoBuffer,
                b.logo_name ?? null,
                facilitiesArr,
                b.description ?? null,
                b.setup_completed !== undefined ? Boolean(b.setup_completed) : null,
                lat,
                lng,
                req.hospital.id,
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'Hospital not found',
            });
        }

        return res.json({
            success: true,
            message: 'Hospital updated',
            hospital: result.rows[0],
        });

    } catch (error) {
        console.error('Update my hospital error:', error);

        return res.status(500).json({
            success: false,
            message: 'Server error updating hospital',
        });
    }
};


// Serve hospital license document (PDF / Image) directly from database
const getHospitalDocument = async (req, res) => {
    try {
        const hospitalId = parseInt(req.params.id, 10);
        if (isNaN(hospitalId)) {
            return res.status(400).json({ success: false, message: 'Invalid hospital ID' });
        }
        const result = await pool.query(
            'SELECT document_data, document_type, document_name FROM hospitals WHERE id = $1',
            [hospitalId]
        );

        if (result.rows.length === 0 || !result.rows[0].document_data) {
            return res.status(404).json({ success: false, message: 'License document not found' });
        }

        const doc = result.rows[0];
        res.setHeader('Content-Type', doc.document_type || 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${doc.document_name || 'license.pdf'}"`);
        return res.send(doc.document_data);
    } catch (error) {
        console.error('Error fetching license document:', error);
        return res.status(500).json({ success: false, message: 'Server error' });
    }
};


// Serve hospital registration certificate (PDF / Image) directly from database
const getHospitalCertificate = async (req, res) => {
    try {
        const hospitalId = parseInt(req.params.id, 10);
        if (isNaN(hospitalId)) {
            return res.status(400).json({ success: false, message: 'Invalid hospital ID' });
        }
        const result = await pool.query(
            'SELECT certificate_data, certificate_data_type, certificate_doc_name FROM hospitals WHERE id = $1',
            [hospitalId]
        );

        if (result.rows.length === 0 || !result.rows[0].certificate_data) {
            return res.status(404).json({ success: false, message: 'Certificate not found' });
        }

        const cert = result.rows[0];
        res.setHeader('Content-Type', cert.certificate_data_type || 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${cert.certificate_doc_name || 'certificate.pdf'}"`);
        return res.send(cert.certificate_data);
    } catch (error) {
        console.error('Error fetching certificate:', error);
        return res.status(500).json({ success: false, message: 'Server error' });
    }
};


// Serve hospital logo directly from database
const getHospitalLogo = async (req, res) => {
    try {
        const hospitalId = parseInt(req.params.id, 10);
        if (isNaN(hospitalId)) {
            return res.status(400).json({ success: false, message: 'Invalid hospital ID' });
        }
        const result = await pool.query(
            'SELECT logo_data, logo_name FROM hospitals WHERE id = $1',
            [hospitalId]
        );

        if (result.rows.length === 0 || !result.rows[0].logo_data) {
            return res.status(404).json({ success: false, message: 'Logo not found' });
        }

        const logo = result.rows[0];
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Content-Disposition', `inline; filename="${logo.logo_name || 'logo.png'}"`);
        return res.send(logo.logo_data);
    } catch (error) {
        console.error('Error fetching logo:', error);
        return res.status(500).json({ success: false, message: 'Server error' });
    }
};

module.exports = {
    registerHospital,
    resubmitHospital,
    getMyHospital,
    updateMyHospital,
    updateHospitalStatus,
    getHospitalDocument,
    getHospitalCertificate,
    getHospitalLogo,
};
