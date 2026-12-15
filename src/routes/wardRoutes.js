const express = require("express");
const wardController = require("../controllers/wardController");
const authenticate = require("../middleware/auth");
const authorizeRoles = require("../middleware/rbac");
const { ROLES } = require("../config/auth");

const router = express.Router();

router.get(
  "/",
  authenticate,
  authorizeRoles(ROLES.CITIZEN, ROLES.FIELD_OFFICER, ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN),
  wardController.listWards
);

module.exports = router;
