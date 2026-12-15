const express = require("express");
const analyticsController = require("../controllers/analyticsController");
const authenticate = require("../middleware/auth");
const authorizeRoles = require("../middleware/rbac");
const { ROLES } = require("../config/auth");

const router = express.Router();
router.use(
  authenticate,
  authorizeRoles(
    ROLES.CITIZEN,
    ROLES.FIELD_OFFICER,
    ROLES.WARD_ADMIN,
    ROLES.SUPER_ADMIN
  )
);

router.get("/summary", analyticsController.getSummary);
router.get("/overview", analyticsController.getOverview);
router.get("/monthly-trends", analyticsController.getMonthlyTrends);
router.get("/department-wise", analyticsController.getDepartmentWise);
router.get("/ward-wise", analyticsController.getWardWise);
router.get("/sla-performance", analyticsController.getSlaPerformance);

module.exports = router;