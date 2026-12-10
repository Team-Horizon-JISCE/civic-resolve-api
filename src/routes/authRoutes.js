const express = require("express");
const authController = require("../controllers/authController");
const authenticate = require("../middleware/auth");

const router = express.Router();

router.post("/signup", authController.registerCitizen);
router.post("/login", authController.loginUser);
router.post("/refresh", authController.refreshAccessToken);
router.post("/logout", authController.logoutUser);
router.get("/me", authenticate, authController.getCurrentUser);

module.exports = router;