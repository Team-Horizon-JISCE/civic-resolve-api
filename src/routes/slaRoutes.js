const express = require("express");
const adminController = require("../controllers/adminController");
const analyticsController = require("../controllers/analyticsController");
const authenticate = require("../middleware/auth");
const authorizeRoles = require("../middleware/rbac");
const { ROLES } = require("../config/auth");

const router = express.Router();
router.use(authenticate);

router.get(
  "/rules",
  authorizeRoles(ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN),
  adminController.listSlaRules
);
router.get(
  "/rules/:id",
  authorizeRoles(ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN),
  adminController.getSlaRule
);
router.post(
  "/rules",
  authorizeRoles(ROLES.SUPER_ADMIN),
  adminController.createSlaRule
);
router.patch(
  "/rules/:id",
  authorizeRoles(ROLES.SUPER_ADMIN),
  adminController.updateSlaRule
);
router.delete(
  "/rules/:id",
  authorizeRoles(ROLES.SUPER_ADMIN),
  adminController.deleteSlaRule
);
router.get(
  "/analytics",
  authorizeRoles(ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN),
  analyticsController.getSlaAnalytics
);

module.exports = router;
