const Notification = require("../models/Notification");
const { authorizationError, requireObjectId } = require("../services/authorizationService");

const TITLES = Object.freeze({
  complaint_created: "Complaint submitted",
  complaint_assigned: "Complaint assigned",
  status_updated: "Complaint status updated",
  complaint_resolved: "Complaint resolved",
  sla_warning: "SLA deadline approaching",
  sla_breached: "Complaint SLA escalated",
  complaint_escalated: "Complaint escalated",
  duplicate_flagged: "Complaint flagged as duplicate",
  staff_created: "Staff account created"
});

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function pagination(query) {
  const page = query.page === undefined ? 1 : Number(query.page);
  const limit = query.limit === undefined ? 20 : Number(query.limit);
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    (page - 1) * limit > 100000
  ) {
    throw authorizationError(400, "page must be positive and limit must be between 1 and 100");
  }
  return { page, limit };
}

function readFilter(query) {
  if (query.unread !== undefined && query.isRead !== undefined) {
    throw authorizationError(400, "Use either unread or isRead, not both");
  }
  if (query.unread !== undefined) {
    if (query.unread !== "true" && query.unread !== "false") {
      throw authorizationError(400, "unread must be true or false");
    }
    return query.unread === "true" ? { read: { $ne: true } } : { read: true };
  }
  if (query.isRead !== undefined) {
    if (query.isRead !== "true" && query.isRead !== "false") {
      throw authorizationError(400, "isRead must be true or false");
    }
    return query.isRead === "true" ? { read: true } : { read: { $ne: true } };
  }
  return {};
}

function serializeNotification(notification) {
  const isRead = notification.read === true;
  const complaintId = notification.complaint
    ? notification.complaint._id
      ? notification.complaint._id.toString()
      : notification.complaint.toString()
    : null;
  return {
    _id: notification._id.toString(),
    id: notification._id.toString(),
    type: notification.type,
    title: notification.title || TITLES[notification.type] || "Notification",
    message: notification.message,
    complaint: complaintId,
    complaintId,
    read: isRead,
    isRead,
    readAt: notification.readAt || null,
    createdAt: notification.createdAt,
    updatedAt: notification.updatedAt
  };
}

exports.listNotifications = asyncRoute(async (req, res) => {
  if (!req.user) throw authorizationError(401, "Authentication required");
  const { page, limit } = pagination(req.query);
  const filter = { user: req.user._id, ...readFilter(req.query) };
  const sort = req.query.sort === undefined ? "desc" : req.query.sort;
  if (sort !== "asc" && sort !== "desc") {
    throw authorizationError(400, "sort must be asc or desc");
  }
  const [notifications, total] = await Promise.all([
    Notification.find(filter)
      .select("type title message complaint read readAt createdAt updatedAt")
      .sort({ createdAt: sort === "asc" ? 1 : -1, _id: sort === "asc" ? 1 : -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Notification.countDocuments(filter)
  ]);
  return res.status(200).json({
    success: true,
    notifications: notifications.map(serializeNotification),
    pagination: { page, limit, total }
  });
});

exports.getUnreadCount = asyncRoute(async (req, res) => {
  if (!req.user) throw authorizationError(401, "Authentication required");
  const count = await Notification.countDocuments({
    user: req.user._id,
    read: { $ne: true }
  });
  return res.status(200).json({ success: true, unreadCount: count });
});

exports.markNotificationRead = asyncRoute(async (req, res) => {
  if (!req.user) throw authorizationError(401, "Authentication required");
  const id = requireObjectId(req.params.id, "notification ID");
  let notification = await Notification.findOneAndUpdate(
    { _id: id, user: req.user._id, read: { $ne: true } },
    { $set: { read: true, readAt: new Date() } },
    { new: true, runValidators: true }
  );
  if (!notification) {
    notification = await Notification.findOne({ _id: id, user: req.user._id })
      .select("type title message complaint read readAt createdAt updatedAt");
  }
  if (!notification) throw authorizationError(404, "Notification not found");
  return res.status(200).json({
    success: true,
    notification: serializeNotification(notification)
  });
});

exports.markAllNotificationsRead = asyncRoute(async (req, res) => {
  if (!req.user) throw authorizationError(401, "Authentication required");
  const readAt = new Date();
  const result = await Notification.updateMany(
    { user: req.user._id, read: { $ne: true } },
    { $set: { read: true, readAt } }
  );
  return res.status(200).json({
    success: true,
    modifiedCount: result.modifiedCount
  });
});

exports.deleteNotification = asyncRoute(async (req, res) => {
  if (!req.user) throw authorizationError(401, "Authentication required");
  const id = requireObjectId(req.params.id, "notification ID");
  const notification = await Notification.findOneAndDelete({
    _id: id,
    user: req.user._id
  });
  if (!notification) throw authorizationError(404, "Notification not found");
  return res.status(204).end();
});
