const express = require('express');
const router = express.Router();
const verifyToken = require('../middleware/auth');
const { requireRole } = require('../middleware/role');
const {
    getMasterDepartments,
    addDepartmentsBulk,
    requestOtherDepartment,
    getDepartments,
    createDepartment,
    toggleDepartment,
    updateDepartment,
    deleteDepartment,
} = require('../controllers/department.controller');

// Master catalog + bulk/custom department actions (manager)
router.get('/master', verifyToken, requireRole('manager'), getMasterDepartments);
router.post('/bulk', verifyToken, requireRole('manager'), addDepartmentsBulk);
router.post('/request-other', verifyToken, requireRole('manager'), requestOtherDepartment);

// anyone logged in can read (patients only see active approved departments of approved hospitals)
router.get('/', verifyToken, getDepartments);

// only the hospital's manager can change departments
router.post('/', verifyToken, requireRole('manager'), createDepartment);
router.patch('/:id/toggle', verifyToken, requireRole('manager'), toggleDepartment);
router.put('/:id', verifyToken, requireRole('manager'), updateDepartment);
router.delete('/:id', verifyToken, requireRole('manager'), deleteDepartment);

module.exports = router;
