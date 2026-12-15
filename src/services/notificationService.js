const mongoose = require("mongoose");
const Notification = require("../models/Notification");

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

function getComplaintId(complaint) {
  const id = complaint && (complaint._id || complaint.id);
  if (!id || !mongoose.isValidObjectId(id)) {
    throw new TypeError("A valid complaint is required for this notification");
  }
  return id;
}

async function createNotification({
  recipientUserId,
  userId,
  type,
  title,
  message,
  complaintId = null,
  eventKey
}) {
  const recipient = recipientUserId || userId;
  if (!recipient || !mongoose.isValidObjectId(recipient)) {
    throw new TypeError("A valid notification recipient is required");
  }
  if (complaintId !== null && !mongoose.isValidObjectId(complaintId)) {
    throw new TypeError("A valid complaint ID is required");
  }
  if (typeof message !== "string" || !message.trim() || message.trim().length > 500) {
    throw new TypeError("Notification message must be between 1 and 500 characters");
  }
  const notification = {
    user: recipient,
    complaint: complaintId,
    type,
    title: title || TITLES[type] || "Notification",
    message: message.trim()
  };
  if (eventKey !== undefined) {
    if (typeof eventKey !== "string" || !eventKey.trim() || eventKey.length > 250) {
      throw new TypeError("Notification event key is invalid");
    }
    notification.eventKey = eventKey;
    try {
      return await Notification.findOneAndUpdate(
        { eventKey },
        { $setOnInsert: notification },
        { upsert: true, new: true, setDefaultsOnInsert: true, runValidators: true }
      );
    } catch (error) {
      if (error.code === 11000) {
        const existing = await Notification.findOne({ eventKey });
        if (existing) return existing;
      }
      throw error;
    }
  }
  return Notification.create(notification);
}

async function notifyUsers({ userIds, complaintId = null, type, title, message, eventKey }) {
  const uniqueIds = [...new Set((userIds || []).filter(Boolean).map(id => id.toString()))];
  if (!uniqueIds.length) return [];

  const results = await Promise.allSettled(uniqueIds.map(user =>
    createNotification({
      recipientUserId: user,
      complaintId,
      type,
      title,
      message,
      eventKey: eventKey ? `${eventKey}:${user}` : undefined
    })
  ));
  results.forEach(result => {
    if (result.status === "rejected") {
      console.error("Notification delivery failed:", result.reason.name || "Error");
    }
  });
  return results;
}

async function notifyComplaintSubmitted({ complaint, recipientUserIds, eventId = "submitted" }) {
  const complaintId = getComplaintId(complaint);
  return notifyUsers({
    userIds: recipientUserIds,
    complaintId,
    type: "complaint_created",
    title: "Complaint submitted",
    message: `Complaint ${complaint.trackingId || complaintId} was submitted.`,
    eventKey: `complaint-submitted:${complaintId}:${eventId}`
  });
}

async function notifyComplaintAssigned({ complaint, recipientUserIds, eventId }) {
  const complaintId = getComplaintId(complaint);
  const assignmentId = eventId || new mongoose.Types.ObjectId().toString();
  return notifyUsers({
    userIds: recipientUserIds,
    complaintId,
    type: "complaint_assigned",
    title: "Complaint assigned",
    message: `Complaint ${complaint.trackingId || complaintId} was assigned to a field officer.`,
    eventKey: `complaint-assigned:${complaintId}:${assignmentId}`
  });
}

async function notifyStatusUpdated({ complaint, recipientUserIds, status, eventId }) {
  const complaintId = getComplaintId(complaint);
  return notifyUsers({
    userIds: recipientUserIds,
    complaintId,
    type: "status_updated",
    title: "Complaint status updated",
    message: `Complaint ${complaint.trackingId || complaintId} status changed to ${status}.`,
    eventKey: eventId ? `complaint-status:${complaintId}:${eventId}` : undefined
  });
}

async function notifyComplaintResolved({ complaint, recipientUserIds, eventId }) {
  const complaintId = getComplaintId(complaint);
  return notifyUsers({
    userIds: recipientUserIds,
    complaintId,
    type: "complaint_resolved",
    title: "Complaint resolved",
    message: `Complaint ${complaint.trackingId || complaintId} has been resolved.`,
    eventKey: eventId ? `complaint-resolved:${complaintId}:${eventId}` : undefined
  });
}

async function notifySLAWarning({ complaint, recipientUserIds, reminderAt }) {
  const complaintId = getComplaintId(complaint);
  const reminderKey = reminderAt instanceof Date
    ? reminderAt.toISOString()
    : String(reminderAt || "reminder");
  return notifyUsers({
    userIds: recipientUserIds,
    complaintId,
    type: "sla_warning",
    title: "SLA deadline approaching",
    message: `Complaint ${complaint.trackingId || complaintId} is approaching its resolution deadline.`,
    eventKey: `sla-reminder:${complaintId}:${reminderKey}`
  });
}

async function notifyComplaintEscalated({ complaint, recipientUserIds, level }) {
  const complaintId = getComplaintId(complaint);
  return notifyUsers({
    userIds: recipientUserIds,
    complaintId,
    type: "sla_breached",
    title: "Complaint SLA escalated",
    message: `Complaint ${complaint.trackingId || complaintId} exceeded its resolution SLA (escalation level ${level}).`,
    eventKey: `sla-escalation:${complaintId}:${level}`
  });
}

async function notifyStaffAccountCreated({ staff }) {
  const staffId = staff && (staff._id || staff.id);
  if (!staffId || !mongoose.isValidObjectId(staffId)) {
    throw new TypeError("A valid staff account is required for this notification");
  }
  return notifyUsers({
    userIds: [staffId],
    type: "staff_created",
    title: "Staff account created",
    message: "Your staff account has been created. Sign in using the credentials shared with you.",
    eventKey: `staff-created:${staffId}`
  });
}

module.exports = {
  createNotification,
  notifyComplaintAssigned,
  notifyComplaintEscalated,
  notifyComplaintResolved,
  notifyComplaintSubmitted,
  notifySLAWarning,
  notifyStaffAccountCreated,
  notifyStatusUpdated,
  notifyUsers
};
