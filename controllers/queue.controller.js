// Manager queue control: Call Next, Complete, Skip no-show, Recall, Priority
const pool = require('../config/db');
const { AppError, needId } = require('../utils/http');
const { ensureReceptionistSchema } = require('./receptionist.controller');
const { todayStr, isDateStr } = require('../utils/dates');
const queue = require('../services/queue.service');
const { managerStats } = require('../services/stats.service');

const dateOf = (v) => {
    if (v === undefined || v === null || v === '') return todayStr();
    if (!isDateStr(v)) throw new AppError(400, 'Invalid date, use YYYY-MM-DD');
    return v;
};

const ensureDoctorAccess = async (req, doctorId) => {
    if (req.userRole !== 'receptionist') return;
    await ensureReceptionistSchema();
    const { rows } = await pool.query(
        'SELECT 1 FROM receptionist_doctors WHERE receptionist_id = $1 AND doctor_id = $2',
        [req.userId, doctorId]
    );
    if (!rows[0]) throw new AppError(403, 'You are not assigned to this doctor');
};

// GET /api/queue/doctors
const doctors = async (req, res) => {
    if (req.userRole === 'receptionist') {
        await ensureReceptionistSchema();
        const { rows } = await pool.query(
            `SELECT d.id, d.name, d.specialization, d.department_id, dept.name AS department_name
             FROM doctors d
             JOIN receptionist_doctors rd ON rd.doctor_id = d.id
             LEFT JOIN departments dept ON dept.id = d.department_id
             WHERE rd.receptionist_id = $1 AND d.hospital_id = $2
             ORDER BY d.name`,
            [req.userId, req.hospital.id]
        );
        return res.json({ success: true, doctors: rows });
    }
    const { rows } = await pool.query(
        `SELECT d.id, d.name, d.specialization, d.department_id, dept.name AS department_name
         FROM doctors d
         LEFT JOIN departments dept ON dept.id = d.department_id
         WHERE d.hospital_id = $1
         ORDER BY d.name`,
        [req.hospital.id]
    );
    res.json({ success: true, doctors: rows });
};

// GET /api/queue/stats?date=         (manager dashboard)
const stats = async (req, res) => {
    res.json({ success: true, stats: await managerStats(req.hospital.id, dateOf(req.query.date)) });
};

// GET /api/queue/:doctorId?date=
const overview = async (req, res) => {
    const doctorId = needId(req.params.doctorId, 'doctor id');
    await ensureDoctorAccess(req, doctorId);
    res.json({ success: true, queue: await queue.getOverview(req.hospital.id, doctorId, dateOf(req.query.date)) });
};

// POST /api/queue/:doctorId/call-next   { date? }
const callNext = async (req, res) => {
    const doctorId = needId(req.params.doctorId, 'doctor id');
    await ensureDoctorAccess(req, doctorId);
    const r = await queue.callNext(req.hospital.id, doctorId, dateOf(req.body && req.body.date));
    res.json({ success: true, message: `Token #${r.token.token_number} is now being served`, ...r });
};

const complete = async (req, res) => res.json({ success: true, message: 'Token marked as done', token: await queue.complete(req.hospital.id, needId(req.params.id, 'token id')) });
const completeCurrent = async (req, res) => {
    const doctorId = needId(req.params.doctorId, 'doctor id');
    await ensureDoctorAccess(req, doctorId);
    const token = await queue.completeCurrent(req.hospital.id, doctorId, dateOf(req.body && req.body.date));
    res.json({ success: true, message: `Token #${token.token_number} marked as done`, token });
};
const skip = async (req, res) => res.json({ success: true, message: 'Token skipped', token: await queue.skip(req.hospital.id, needId(req.params.id, 'token id')) });
const recall = async (req, res) => res.json({ success: true, message: 'Token put back in the queue', token: await queue.recall(req.hospital.id, needId(req.params.id, 'token id')) });
const cancel = async (req, res) => res.json({ success: true, message: 'Token cancelled', token: await queue.managerCancel(req.hospital.id, needId(req.params.id, 'token id')) });

// PATCH /api/queue/tokens/:id/priority   { approved: true|false }
const priority = async (req, res) => {
    const approved = req.body && req.body.approved;
    if (typeof approved !== 'boolean') throw new AppError(400, 'approved (true/false) is required');
    res.json({ success: true, message: approved ? 'Priority approved' : 'Priority rejected', token: await queue.setPriority(req.hospital.id, needId(req.params.id, 'token id'), approved) });
};

// POST /api/queue/:doctorId/walk-in
const walkIn = async (req, res) => {
    const doctorId = needId(req.params.doctorId, 'doctor id');
    await ensureDoctorAccess(req, doctorId);
    const date = dateOf(req.body && req.body.date);
    const token = await queue.issueWalkIn(req.hospital.id, doctorId, req.userId, date, req.body || {});
    res.status(201).json({ success: true, message: `Walk-in token #${token.token_number} issued`, token });
};

module.exports = { doctors, stats, overview, callNext, complete, completeCurrent, skip, recall, cancel, priority, walkIn };
