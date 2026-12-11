const express = require('express');
const router = express.Router();
const verifyToken = require('../middleware/auth');
const { requireRole, managerHospital } = require('../middleware/role');
const { h } = require('../utils/http');
const {
    getDashboardSummary,
    getLeavesAndHolidays,
    saveDoctorLeaves,
    deleteDoctorLeave,
    addHospitalHolidays,
    deleteHospitalHoliday,
    getTokenSettings,
    updateTokenSettings,
} = require('../controllers/manager_portal.controller');
const {
    listReceptionists,
    createReceptionist,
    updateReceptionist,
    deleteReceptionist,
} = require('../controllers/receptionist.controller');

const manager = [verifyToken, requireRole('manager'), managerHospital];

router.get('/summary', ...manager, h(getDashboardSummary));
router.get('/leaves', ...manager, h(getLeavesAndHolidays));
router.put('/doctor-leaves', ...manager, h(saveDoctorLeaves));
router.delete('/doctor-leaves/:id', ...manager, h(deleteDoctorLeave));
router.post('/holidays', ...manager, h(addHospitalHolidays));
router.delete('/holidays/:id', ...manager, h(deleteHospitalHoliday));
router.get('/settings', ...manager, h(getTokenSettings));
router.put('/settings', ...manager, h(updateTokenSettings));

router.get('/receptionists', ...manager, h(listReceptionists));
router.post('/receptionists', ...manager, h(createReceptionist));
router.patch('/receptionists/:id', ...manager, h(updateReceptionist));
router.delete('/receptionists/:id', ...manager, h(deleteReceptionist));

module.exports = router;
