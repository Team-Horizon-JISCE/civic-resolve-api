const express = require("express");
const notificationController = require("../controllers/notificationController");
const authenticate = require("../middleware/auth");

const router = express.Router();
router.use(authenticate);
router.get("/", notificationController.listNotifications);
router.get("/unread-count", notificationController.getUnreadCount);
router.patch("/read-all", notificationController.markAllNotificationsRead);
router.patch("/:id/read", notificationController.markNotificationRead);
router.delete("/:id", notificationController.deleteNotification);

module.exports = router;