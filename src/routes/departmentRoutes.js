const express = require("express");
const departmentController = require("../controllers/departmentController");
const authenticate = require("../middleware/auth");
const authorizeRoles = require("../middleware/rbac");
const { ROLES } = require("../config/auth");

const router = express.Router();
router.use(authenticate);

router.get(
  "/",
  authorizeRoles(ROLES.CITIZEN, ROLES.FIELD_OFFICER, ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN),
  departmentController.listDepartments
);
router.get(
  "/:id",
  authorizeRoles(ROLES.CITIZEN, ROLES.FIELD_OFFICER, ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN),
  departmentController.getDepartment
);
router.post("/", authorizeRoles(ROLES.SUPER_ADMIN), departmentController.createDepartment);
router.patch("/:id", authorizeRoles(ROLES.SUPER_ADMIN), departmentController.updateDepartment);

module.exports = router;