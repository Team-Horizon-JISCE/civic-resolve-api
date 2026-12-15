const express = require("express");
const { rateLimit } = require("express-rate-limit");
const authController = require("../controllers/authController");
const authenticate = require("../middleware/auth");

const router = express.Router();
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler(req, res) {
    return res.status(429).json({
      success: false,
      message: "Too many login attempts. Please try again later."
    });
  }
});

router.post("/signup", authController.registerCitizen);
router.post("/login", loginLimiter, authController.loginUser);
router.post("/refresh", authController.refreshAccessToken);
router.post("/logout", authController.logoutUser);
router.get("/me", authenticate, authController.getCurrentUser);

module.exports = router;