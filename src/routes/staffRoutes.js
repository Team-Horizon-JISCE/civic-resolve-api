const express = require("express");
const adminController = require("../controllers/adminController");
const authenticate = require("../middleware/auth");
const authorizeRoles = require("../middleware/rbac");
const { ROLES } = require("../config/auth");

const router = express.Router();
router.use(authenticate);
router.use(authorizeRoles(ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN));

router.post("/", adminController.createStaff);
router.get("/", adminController.listStaff);
router.get("/:id", adminController.getStaff);
router.patch("/:id", adminController.updateStaff);
router.patch("/:id/status", adminController.updateStaffStatus);

module.exports = router;
