const express = require("express");
const adminController = require("../controllers/adminController");
const authenticate = require("../middleware/auth");
const authorizeRoles = require("../middleware/rbac");
const { ROLES } = require("../config/auth");

const router = express.Router();
router.use(authenticate);

router.get(
  "/users",
  authorizeRoles(ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN),
  adminController.listManagedUsers
);
router.get(
  "/users/:id",
  authorizeRoles(ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN),
  adminController.getManagedUser
);
router.post(
  "/users",
  authorizeRoles(ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN),
  adminController.createManagedUser
);
router.patch(
  "/users/:id",
  authorizeRoles(ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN),
  adminController.updateManagedUser
);

router.get("/sla-rules", authorizeRoles(ROLES.SUPER_ADMIN), adminController.listSlaRules);
router.post("/sla-rules", authorizeRoles(ROLES.SUPER_ADMIN), adminController.createSlaRule);
router.patch("/sla-rules/:id", authorizeRoles(ROLES.SUPER_ADMIN), adminController.updateSlaRule);

module.exports = router;
