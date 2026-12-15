const express = require("express");
const { rateLimit } = require("express-rate-limit");
const complaintController = require("../controllers/complaintController");
const authenticate = require("../middleware/auth");
const authorizeRoles = require("../middleware/rbac");
const upload = require("../middleware/upload");
const { ROLES } = require("../config/auth");

const router = express.Router();
const publicTrackingLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { success: false, message: "Too many tracking requests; try again later" }
});

router.get("/track/:trackingId", publicTrackingLimiter, complaintController.trackComplaint);
router.use(authenticate);

router.get(
  "/",
  authorizeRoles(ROLES.CITIZEN, ROLES.FIELD_OFFICER, ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN),
  complaintController.listComplaints
);
router.post(
  "/",
  authorizeRoles(ROLES.CITIZEN),
  upload.complaintImages,
  complaintController.createComplaint
);
router.get(
  "/:id/history",
  authorizeRoles(ROLES.CITIZEN, ROLES.FIELD_OFFICER, ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN),
  complaintController.getComplaintHistory
);
router.get(
  "/:id",
  authorizeRoles(ROLES.CITIZEN, ROLES.FIELD_OFFICER, ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN),
  complaintController.getComplaint
);
router.patch(
  "/:id/assign",
  authorizeRoles(ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN),
  complaintController.assignComplaint
);
router.patch(
  "/:id/status",
  authorizeRoles(ROLES.FIELD_OFFICER, ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN),
  complaintController.updateComplaintStatus
);
router.post(
  "/:id/proof",
  authorizeRoles(ROLES.FIELD_OFFICER),
  complaintController.authorizeResolutionProof,
  upload.resolutionProof,
  complaintController.addResolutionProof
);
router.post(
  "/:id/rating",
  authorizeRoles(ROLES.CITIZEN),
  complaintController.rateResolvedComplaint
);

module.exports = router;