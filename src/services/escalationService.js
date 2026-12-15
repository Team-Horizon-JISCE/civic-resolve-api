const Complaint = require("../models/Complaint");
const Department = require("../models/Department");
const SLARule = require("../models/SLARule");
const User = require("../models/User");
const { ROLES } = require("../config/auth");
const { notifyComplaintEscalated, notifySLAWarning } = require("./notificationService");

const TERMINAL_STATUSES = ["resolved", "closed", "rejected"];
const ALLOWED_NOTIFICATION_ROLES = [
  ROLES.FIELD_OFFICER,
  ROLES.WARD_ADMIN,
  ROLES.SUPER_ADMIN
];

function calculateDeadlineAt(startedAt, resolutionHours) {
  const start = new Date(startedAt);
  if (Number.isNaN(start.getTime()) || !Number.isFinite(resolutionHours) || resolutionHours <= 0) {
    throw new TypeError("A valid start time and positive resolution duration are required");
  }
  return new Date(start.getTime() + resolutionHours * 60 * 60 * 1000);
}

function isReminderDue(deadlineAt, reminderBeforeHours, now, alreadySentAt) {
  const deadline = new Date(deadlineAt);
  return !alreadySentAt &&
    Number.isFinite(reminderBeforeHours) &&
    reminderBeforeHours > 0 &&
    deadline > now &&
    now.getTime() >= deadline.getTime() - reminderBeforeHours * 60 * 60 * 1000;
}

function nextEscalationLevel(chain, currentLevel) {
  return [...(chain || [])]
    .filter(entry => Number.isInteger(entry.level) && entry.level > currentLevel)
    .sort((left, right) => left.level - right.level)[0] || null;
}

async function calculateDeadline(category, priority, startedAt = new Date()) {
  const rule = await SLARule.findOne({ category, priority, isActive: true })
    .select("resolutionHours");
  return rule ? calculateDeadlineAt(startedAt, rule.resolutionHours) : null;
}

async function recalculateOpenComplaintsForRule(rule, resetReminder = false) {
  if (!rule) return 0;
  const now = new Date();
  const cursor = Complaint.find({
    category: rule.category,
    priority: rule.priority,
    status: { $nin: TERMINAL_STATUSES }
  }).select("_id createdAt status slaStatus");
  let updatedCount = 0;

  for await (const complaint of cursor.cursor()) {
    const deadline = calculateDeadlineAt(complaint.createdAt || now, rule.resolutionHours);
    const update = {
      slaDeadline: deadline,
      slaStatus: complaint.slaStatus === "breached" && deadline <= now ? "breached" : "within_sla"
    };
    if (resetReminder) update.slaReminderSentAt = null;
    const result = await Complaint.updateOne(
      {
        _id: complaint._id,
        status: complaint.status,
        category: rule.category,
        priority: rule.priority
      },
      { $set: update }
    );
    if (result.modifiedCount > 0) updatedCount += 1;
  }
  return updatedCount;
}

async function activeUserIds(ids) {
  const uniqueIds = [...new Set((ids || []).filter(Boolean).map(id => id.toString()))];
  if (!uniqueIds.length) return [];
  const users = await User.find({
    _id: { $in: uniqueIds },
    isActive: true
  }).select("_id role").lean();
  return users
    .filter(user => ALLOWED_NOTIFICATION_ROLES.includes(String(user.role).toUpperCase()))
    .map(user => user._id);
}

async function activeWardAdminIds(wardId) {
  if (!wardId) return [];
  const admins = await User.find({
    wardId,
    isActive: true,
    role: { $in: [ROLES.WARD_ADMIN, ROLES.WARD_ADMIN.toLowerCase()] }
  }).select("_id").lean();
  return admins.map(admin => admin._id);
}

async function reminderRecipients(complaint, department) {
  const wardAdmins = await activeWardAdminIds(complaint.wardId);
  return activeUserIds([
    complaint.assignedOfficer,
    department && department.headOfficer,
    ...wardAdmins
  ]);
}

async function escalationRecipients(complaint, department, nextEntry) {
  const wardAdmins = await activeWardAdminIds(complaint.wardId);
  const departmentHead = department && department.headOfficer;
  let administrators = await activeUserIds([departmentHead, ...wardAdmins]);
  if (!administrators.length) {
    const superAdmins = await User.find({
      isActive: true,
      role: { $in: [ROLES.SUPER_ADMIN, ROLES.SUPER_ADMIN.toLowerCase()] }
    }).select("_id").lean();
    administrators = superAdmins.map(admin => admin._id);
  }
  const escalationTargets = await activeUserIds([
    nextEntry && nextEntry.officer,
    complaint.assignedOfficer
  ]);
  const recipients = new Map(
    [...administrators, ...escalationTargets].map(id => [id.toString(), id])
  );
  return [...recipients.values()];
}

async function processComplaintAfterChange(complaint, now = new Date()) {
  if (!complaint || !complaint.slaDeadline || TERMINAL_STATUSES.includes(complaint.status)) return null;

  try {
    const rule = await SLARule.findOne({
      category: complaint.category,
      priority: complaint.priority
    }).select("reminderBeforeHours escalationIntervalHours");
    if (!rule) return null;

    const department = complaint.assignedDepartment
      ? await Department.findById(complaint.assignedDepartment).select("headOfficer escalationChain")
      : null;
    const chain = department && Array.isArray(department.escalationChain)
      ? department.escalationChain
      : [];
    const currentLevel = Number(complaint.escalationLevel) || 0;
    const currentStatus = complaint.slaStatus || "within_sla";
    const deadline = new Date(complaint.slaDeadline);

    if (deadline > now && isReminderDue(
      deadline,
      rule.reminderBeforeHours,
      now,
      complaint.slaReminderSentAt
    )) {
      const recipients = await reminderRecipients(complaint, department);
      if (!recipients.length) return null;
      const reminded = await Complaint.findOneAndUpdate(
        {
          _id: complaint._id,
          status: complaint.status,
          slaDeadline: complaint.slaDeadline,
          slaReminderSentAt: null
        },
        {
          $set: { slaStatus: "warning", slaReminderSentAt: now },
          $push: {
            slaReminders: {
              sentAt: now,
              deadlineAt: complaint.slaDeadline,
              notifiedUsers: recipients
            },
            statusHistory: {
              oldStatus: complaint.status,
              newStatus: complaint.status,
              changedBy: null,
              remarks: "SLA deadline reminder sent",
              eventType: "sla_warning",
              metadata: { deadlineAt: complaint.slaDeadline },
              changedAt: now
            }
          }
        },
        { new: true, runValidators: true }
      ).select("_id trackingId slaStatus slaReminderSentAt escalationLevel escalatedAt");
      if (!reminded) return null;

      await notifySLAWarning({
        complaint,
        recipientUserIds: recipients,
        reminderAt: now
      });
      return reminded;
    }

    if (deadline > now) return null;
    const nextEntry = nextEscalationLevel(chain, currentLevel);
    if (currentStatus === "breached") {
      if (!nextEntry) return null;
      const lastEscalatedAt = complaint.escalatedAt ? new Date(complaint.escalatedAt) : null;
      const intervalMs = rule.escalationIntervalHours * 60 * 60 * 1000;
      if (lastEscalatedAt && now.getTime() - lastEscalatedAt.getTime() < intervalMs) return null;
    } else if (currentLevel > 0 && !nextEntry) {
      return null;
    }

    const escalationLevel = nextEntry
      ? nextEntry.level
      : (currentLevel === 0 ? 1 : currentLevel);
    const recipients = await escalationRecipients(complaint, department, nextEntry);
    if (!recipients.length) return null;

    const escalation = {
      level: escalationLevel,
      escalatedAt: now,
      notifiedUsers: recipients,
      reason: "Resolution deadline exceeded"
    };
    const escalated = await Complaint.findOneAndUpdate(
      {
        _id: complaint._id,
        status: complaint.status,
        slaDeadline: complaint.slaDeadline,
        escalationLevel: currentLevel === 0 ? { $in: [0, null] } : currentLevel,
        slaStatus: currentStatus === "breached"
          ? "breached"
          : { $in: ["within_sla", "warning", null] },
        escalatedAt: complaint.escalatedAt || null
      },
      {
        $set: {
          slaStatus: "breached",
          escalationLevel,
          escalatedAt: now
        },
        $push: {
          escalationHistory: escalation,
          statusHistory: {
            oldStatus: complaint.status,
            newStatus: complaint.status,
            changedBy: null,
            remarks: `SLA escalation level ${escalationLevel}`,
            eventType: "sla_escalation",
            metadata: { level: escalationLevel },
            changedAt: now
          }
        }
      },
      { new: true, runValidators: true }
    ).select("_id trackingId slaStatus slaReminderSentAt escalationLevel escalatedAt");
    if (!escalated) return null;

    await notifyComplaintEscalated({
      complaint,
      recipientUserIds: recipients,
      level: escalationLevel
    });
    return escalated;
  } catch (error) {
    console.error("Complaint escalation failed:", error.name || "Error");
    return null;
  }
}

async function processSlaQueue(now = new Date()) {
  const activeRules = await SLARule.find({}).select("reminderBeforeHours").lean();
  const maxReminderHours = activeRules.reduce(
    (max, rule) => Math.max(max, Number(rule.reminderBeforeHours) || 0),
    0
  );
  const reminderHorizon = new Date(now.getTime() + maxReminderHours * 60 * 60 * 1000);
  const cursor = Complaint.find({
    slaDeadline: { $ne: null, $lte: reminderHorizon },
    status: { $nin: TERMINAL_STATUSES }
  })
    .select("_id trackingId category priority status slaDeadline slaStatus slaReminderSentAt escalationLevel escalatedAt assignedDepartment assignedOfficer wardId")
    .cursor();

  for await (const complaint of cursor) {
    await processComplaintAfterChange(complaint, now);
  }
}

module.exports = {
  calculateDeadline,
  calculateDeadlineAt,
  isReminderDue,
  nextEscalationLevel,
  processComplaintAfterChange,
  processSlaQueue,
  recalculateOpenComplaintsForRule
};
