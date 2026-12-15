const crypto = require("crypto");
const Complaint = require("../models/Complaint");
const ComplaintHistory = require("../models/ComplaintHistory");
const Department = require("../models/Department");
const Ward = require("../models/Ward");
const User = require("../models/User");
const cloudinary = require("../config/cloudinary");
const escalationService = require("../services/escalationService");
const notificationService = require("../services/notificationService");
const {
  authorizationError,
  complaintQuery,
  complaintScope,
  findAccessibleComplaint,
  requireObjectId
} = require("../services/authorizationService");
const { ROLES } = require("../config/auth");

const COMPLAINT_STATUSES = ["pending", "assigned", "in_progress", "resolved", "closed", "rejected"];
const PRIORITIES = ["low", "medium", "high", "critical"];
const TRANSITIONS = {
  pending: ["assigned", "rejected"],
  assigned: ["pending", "in_progress", "rejected"],
  in_progress: ["assigned", "resolved", "rejected"],
  resolved: ["closed"],
  closed: [],
  rejected: ["pending"]
};
const FIELD_OFFICER_TRANSITIONS = {
  assigned: ["in_progress"],
  in_progress: ["resolved"]
};

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function requireBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw authorizationError(400, "A request body is required");
  }
}

function requiredText(value, field, maxLength) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) {
    throw authorizationError(400, `${field} is required and must be at most ${maxLength} characters`);
  }
  return value.trim();
}

function optionalText(value, field, maxLength) {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string" || value.trim().length > maxLength) {
    throw authorizationError(400, `${field} must be at most ${maxLength} characters`);
  }
  return value.trim();
}

function normalizeRole(user) {
  return typeof user.role === "string" ? user.role.toUpperCase() : "";
}

function requireRole(user, allowedRoles) {
  if (!user) throw authorizationError(401, "Authentication required");
  if (!allowedRoles.includes(normalizeRole(user))) {
    throw authorizationError(403, "You are not authorized to perform this action");
  }
}

function parseCoordinate(value, field, minimum, maximum) {
  if (typeof value !== "number" && typeof value !== "string") {
    throw authorizationError(400, `${field} must be a valid coordinate`);
  }
  if (typeof value === "string" && !value.trim()) {
    throw authorizationError(400, `${field} must be a valid coordinate`);
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < minimum || parsed > maximum) {
    throw authorizationError(400, `${field} must be between ${minimum} and ${maximum}`);
  }
  return parsed;
}

function readLocation(body) {
  const location = body.location || {
    address: body.locationAddress,
    latitude: body.latitude,
    longitude: body.longitude
  };
  if (!location || typeof location !== "object" || Array.isArray(location)) {
    throw authorizationError(400, "A valid location is required");
  }
  return {
    address: requiredText(location.address, "location.address", 500),
    latitude: parseCoordinate(location.latitude, "location.latitude", -90, 90),
    longitude: parseCoordinate(location.longitude, "location.longitude", -180, 180)
  };
}

function rejectUntrustedComplaintFields(body) {
  const forbidden = [
    "citizenId",
    "reportedBy",
    "role",
    "status",
    "priority",
    "trackingId",
    "assignedDepartment",
    "departmentId",
    "assignedOfficer",
    "assignedOfficerId",
    "slaDeadline",
    "slaStatus",
    "escalationLevel"
  ];
  if (forbidden.some(field => Object.prototype.hasOwnProperty.call(body, field))) {
    throw authorizationError(400, "Complaint assignment and system fields are set by the server");
  }
  if (Object.prototype.hasOwnProperty.call(body, "images")) {
    throw authorizationError(400, "Upload image files using the images multipart field");
  }
}

function createTrackingId() {
  return `CIV-${crypto.randomBytes(16).toString("hex").toUpperCase()}`;
}

function eventEntry({ oldStatus, newStatus, changedBy, remarks = "", eventType, metadata, changedAt = new Date() }) {
  return {
    oldStatus,
    newStatus,
    changedBy,
    remarks,
    eventType,
    ...(metadata === undefined ? {} : { metadata }),
    changedAt
  };
}

function lastHistoryEventId(complaint) {
  const history = complaint && complaint.statusHistory;
  const event = Array.isArray(history) ? history[history.length - 1] : null;
  return event && event._id ? event._id.toString() : undefined;
}

async function saveHistory(complaintId, entry) {
  try {
    await ComplaintHistory.create({
      complaintId,
      changedBy: entry.changedBy,
      oldStatus: entry.oldStatus,
      newStatus: entry.newStatus,
      remarks: entry.remarks,
      eventType: entry.eventType,
      ...(entry.metadata === undefined ? {} : { metadata: entry.metadata }),
      createdAt: entry.changedAt
    });
  } catch (error) {
    console.error("Complaint history persistence failed:", error.name || "Error");
  }
}

function applySlaState(complaint, slaUpdate) {
  if (!slaUpdate) return;
  complaint.set({
    slaStatus: slaUpdate.slaStatus,
    slaReminderSentAt: slaUpdate.slaReminderSentAt,
    escalationLevel: slaUpdate.escalationLevel,
    escalatedAt: slaUpdate.escalatedAt
  });
}

function wardLabels(ward) {
  return [ward.wardName, ward.wardNumber]
    .filter(value => typeof value === "string")
    .map(value => value.trim());
}

async function departmentForComplaint(category, ward) {
  const departments = await Department.find({
    isActive: true,
    categories: category,
    ward: { $in: wardLabels(ward) }
  }).select("_id headOfficer");
  if (departments.length === 0) {
    throw authorizationError(400, "No active department serves this category in the selected ward");
  }
  if (departments.length > 1) {
    throw authorizationError(409, "More than one department serves this category in the selected ward");
  }
  return departments[0];
}

function safeDate(value, field) {
  if (typeof value !== "string" || !value.trim()) {
    throw authorizationError(400, `${field} must be an ISO date`);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw authorizationError(400, `${field} must be an ISO date`);
  return date;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function complaintListFilter(req) {
  const filter = { ...complaintScope(req.user) };
  if (req.query.status !== undefined) {
    if (!COMPLAINT_STATUSES.includes(req.query.status)) {
      throw authorizationError(400, "Invalid complaint status filter");
    }
    filter.status = req.query.status;
  }
  if (req.query.priority !== undefined) {
    if (!PRIORITIES.includes(req.query.priority)) {
      throw authorizationError(400, "Invalid complaint priority filter");
    }
    filter.priority = req.query.priority;
  }
  if (req.query.category !== undefined) {
    filter.category = requiredText(req.query.category, "category", 100);
  }
  if (req.query.search !== undefined) {
    const search = requiredText(req.query.search, "search", 100);
    filter.trackingId = { $regex: escapeRegex(search), $options: "i" };
  }
  if (req.query.dateFrom !== undefined || req.query.dateTo !== undefined) {
    filter.createdAt = {};
    if (req.query.dateFrom !== undefined) filter.createdAt.$gte = safeDate(req.query.dateFrom, "dateFrom");
    if (req.query.dateTo !== undefined) filter.createdAt.$lte = safeDate(req.query.dateTo, "dateTo");
    if (filter.createdAt.$gte && filter.createdAt.$lte && filter.createdAt.$gte > filter.createdAt.$lte) {
      throw authorizationError(400, "dateFrom must be earlier than or equal to dateTo");
    }
  }
  return filter;
}

exports.listComplaints = asyncRoute(async (req, res) => {
  const filter = complaintListFilter(req);
  const page = req.query.page === undefined ? 1 : Number(req.query.page);
  const limit = req.query.limit === undefined ? 20 : Number(req.query.limit);
  const sort = req.query.sort === undefined ? "desc" : req.query.sort;
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw authorizationError(400, "page must be positive and limit must be between 1 and 100");
  }
  if (!["asc", "desc"].includes(sort)) throw authorizationError(400, "sort must be asc or desc");

  const [complaints, total] = await Promise.all([
    Complaint.find(filter)
      .sort({ createdAt: sort === "asc" ? 1 : -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Complaint.countDocuments(filter)
  ]);
  return res.status(200).json({
    success: true,
    complaints,
    pagination: { page, limit, total }
  });
});

exports.createComplaint = asyncRoute(async (req, res) => {
  requireRole(req.user, [ROLES.CITIZEN]);
  requireBody(req.body);
  rejectUntrustedComplaintFields(req.body);

  const title = requiredText(req.body.title, "title", 200);
  const description = requiredText(req.body.description, "description", 10000);
  const category = requiredText(req.body.category, "category", 100);
  const wardId = requireObjectId(req.body.wardId, "ward ID");
  const ward = await Ward.findById(wardId).select("wardName wardNumber");
  if (!ward) throw authorizationError(400, "The selected ward does not exist");

  const location = readLocation(req.body);
  const department = await departmentForComplaint(category, ward);
  const priority = "medium";
  const now = new Date();
  const slaDeadline = await escalationService.calculateDeadline(category, priority, now);
  const uploadedAssets = [];
  const files = req.files || [];

  try {
    for (const file of files) {
      uploadedAssets.push(await cloudinary.uploadBuffer(file.buffer, "civic-resolve/complaints"));
    }
  } catch (error) {
    await cloudinary.deleteAssets(uploadedAssets);
    throw error;
  }

  const historyEntries = [
    eventEntry({
      oldStatus: null,
      newStatus: "pending",
      changedBy: req.user._id,
      remarks: "Complaint submitted",
      eventType: "submitted",
      changedAt: now
    }),
    eventEntry({
      oldStatus: "pending",
      newStatus: "pending",
      changedBy: req.user._id,
      remarks: "Department assigned",
      eventType: "department_assigned",
      metadata: { departmentId: department._id.toString() },
      changedAt: now
    })
  ];

  let complaint;
  try {
    complaint = await Complaint.create({
      title,
      trackingId: createTrackingId(),
      description,
      category,
      images: uploadedAssets.map(asset => asset.secure_url),
      location,
      wardId: ward._id,
      assignedDepartment: department._id,
      reportedBy: req.user._id,
      status: "pending",
      priority,
      slaDeadline,
      statusHistory: historyEntries
    });
  } catch (error) {
    await cloudinary.deleteAssets(uploadedAssets);
    throw error;
  }

  for (const entry of historyEntries) await saveHistory(complaint._id, entry);
  await notificationService.notifyComplaintSubmitted({
    complaint,
    recipientUserIds: [req.user._id, department.headOfficer]
  });
  return res.status(201).json({ success: true, complaint });
});

exports.trackComplaint = asyncRoute(async (req, res) => {
  const trackingId = requiredText(req.params.trackingId, "tracking ID", 40).toUpperCase();
  if (!/^CIV-[A-F0-9]{32}$/.test(trackingId)) {
    throw authorizationError(400, "Invalid tracking ID");
  }
  const complaint = await Complaint.findOne({ trackingId })
    .select("trackingId status createdAt updatedAt statusHistory.eventType statusHistory.newStatus statusHistory.changedAt")
    .lean();
  if (!complaint) throw authorizationError(404, "Complaint not found");

  const history = (complaint.statusHistory || [])
    .filter(entry =>
      !entry.eventType ||
      ["submitted", "assigned", "status_changed", "resolution_completed"].includes(entry.eventType)
    )
    .map(entry => ({ status: entry.newStatus, changedAt: entry.changedAt }));
  return res.status(200).json({
    success: true,
    complaint: {
      trackingId: complaint.trackingId,
      status: complaint.status,
      createdAt: complaint.createdAt,
      updatedAt: complaint.updatedAt,
      history
    }
  });
});

exports.getComplaint = asyncRoute(async (req, res) => {
  const complaint = await findAccessibleComplaint(req.params.id, req.user);
  return res.status(200).json({ success: true, complaint });
});

exports.getComplaintHistory = asyncRoute(async (req, res) => {
  const complaint = await findAccessibleComplaint(req.params.id, req.user);
  const embedded = (complaint.statusHistory || []).map(entry => ({
    oldStatus: entry.oldStatus,
    newStatus: entry.newStatus,
    changedBy: entry.changedBy,
    remarks: entry.remarks,
    eventType: entry.eventType || "status_changed",
    metadata: entry.metadata,
    createdAt: entry.changedAt
  }));
  const persisted = await ComplaintHistory.find({ complaintId: complaint._id })
    .sort({ createdAt: 1 })
    .lean();
  const history = [];
  const seen = new Set();
  for (const entry of [...embedded, ...persisted]) {
    const changedBy = entry.changedBy ? entry.changedBy.toString() : "";
    const createdAt = new Date(entry.createdAt || entry.changedAt || 0).toISOString();
    const key = [
      entry.eventType || "status_changed",
      changedBy,
      entry.oldStatus || "",
      entry.newStatus,
      entry.remarks || "",
      createdAt
    ].join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    history.push({ ...entry, createdAt });
  }
  history.sort((left, right) => new Date(left.createdAt) - new Date(right.createdAt));
  return res.status(200).json({ success: true, history });
});

exports.assignComplaint = asyncRoute(async (req, res) => {
  requireRole(req.user, [ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN]);
  requireBody(req.body);
  const complaint = await findAccessibleComplaint(req.params.id, req.user);
  if (["closed", "rejected"].includes(complaint.status)) {
    throw authorizationError(409, "Closed or rejected complaints cannot be assigned");
  }
  if (!complaint.assignedDepartment || !complaint.wardId) {
    throw authorizationError(409, "Complaint has no valid department or ward assignment");
  }
  if (
    normalizeRole(req.user) === ROLES.WARD_ADMIN &&
    (!req.user.department || req.user.department.toString() !== complaint.assignedDepartment.toString())
  ) {
    throw authorizationError(403, "You cannot assign complaints outside your department");
  }

  const assignedOfficerId = requireObjectId(req.body.assignedOfficerId, "assigned officer ID");
  const officer = await User.findOne({
    _id: assignedOfficerId,
    role: ROLES.FIELD_OFFICER,
    isActive: true
  }).select("_id wardId department");
  if (!officer) throw authorizationError(404, "Active field officer not found");
  if (officer.wardId?.toString() !== complaint.wardId.toString()) {
    throw authorizationError(403, "The officer is not assigned to this complaint's ward");
  }
  if (officer.department?.toString() !== complaint.assignedDepartment.toString()) {
    throw authorizationError(403, "The officer is not assigned to this complaint's department");
  }

  const oldStatus = complaint.status;
  const newStatus = oldStatus === "pending" ? "assigned" : oldStatus;
  const now = new Date();
  const entry = eventEntry({
    oldStatus,
    newStatus,
    changedBy: req.user._id,
    remarks: "Complaint assigned to a field officer",
    eventType: "assigned",
    metadata: { assignedOfficerId: officer._id.toString() },
    changedAt: now
  });
  const updated = await Complaint.findOneAndUpdate(
    { ...complaintQuery(req.user, req.params.id), status: oldStatus },
    {
      $set: { assignedOfficer: officer._id, status: newStatus },
      $push: { statusHistory: entry }
    },
    { new: true, runValidators: true }
  );
  if (!updated) throw authorizationError(409, "Complaint changed while it was being assigned");

  await saveHistory(updated._id, entry);
  await notificationService.notifyComplaintAssigned({
    complaint: updated,
    recipientUserIds: [officer._id, updated.reportedBy],
    eventId: lastHistoryEventId(updated)
  });
  const slaUpdate = await escalationService.processComplaintAfterChange(updated);
  applySlaState(updated, slaUpdate);
  return res.status(200).json({ success: true, complaint: updated });
});

exports.updateComplaintStatus = asyncRoute(async (req, res) => {
  requireRole(req.user, [ROLES.FIELD_OFFICER, ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN]);
  requireBody(req.body);
  const status = req.body.status;
  if (!COMPLAINT_STATUSES.includes(status)) {
    throw authorizationError(400, "A valid complaint status is required");
  }
  const complaint = await findAccessibleComplaint(req.params.id, req.user);
  const role = normalizeRole(req.user);
  const permitted = role === ROLES.FIELD_OFFICER
    ? FIELD_OFFICER_TRANSITIONS[complaint.status] || []
    : TRANSITIONS[complaint.status] || [];
  if (status !== complaint.status && !permitted.includes(status)) {
    throw authorizationError(409, `Transition from ${complaint.status} to ${status} is not permitted`);
  }
  if (status === "assigned" && !complaint.assignedOfficer) {
    throw authorizationError(409, "Assign a field officer before setting the complaint to assigned");
  }
  const remarks = optionalText(req.body.remarks, "remarks", 2000);
  if (status === "resolved" && !remarks) {
    throw authorizationError(400, "Resolution remarks are required");
  }
  if (status === complaint.status) return res.status(200).json({ success: true, complaint });

  const now = new Date();
  const eventType = status === "resolved" ? "resolution_completed" : "status_changed";
  const entry = eventEntry({
    oldStatus: complaint.status,
    newStatus: status,
    changedBy: req.user._id,
    remarks,
    eventType,
    changedAt: now
  });
  const updated = await Complaint.findOneAndUpdate(
    { ...complaintQuery(req.user, req.params.id), status: complaint.status },
    {
      $set: {
        status,
        ...(status === "resolved" ? { resolvedAt: now } : {})
      },
      $push: { statusHistory: entry }
    },
    { new: true, runValidators: true }
  );
  if (!updated) throw authorizationError(409, "Complaint changed while its status was being updated");

  await saveHistory(updated._id, entry);
  const eventId = lastHistoryEventId(updated);
  if (status === "resolved") {
    await notificationService.notifyComplaintResolved({
      complaint: updated,
      recipientUserIds: [updated.reportedBy],
      eventId
    });
  } else {
    await notificationService.notifyStatusUpdated({
      complaint: updated,
      recipientUserIds: [updated.reportedBy],
      status,
      eventId
    });
  }
  const slaUpdate = await escalationService.processComplaintAfterChange(updated);
  applySlaState(updated, slaUpdate);
  return res.status(200).json({ success: true, complaint: updated });
});

exports.authorizeResolutionProof = asyncRoute(async (req, res, next) => {
  requireRole(req.user, [ROLES.FIELD_OFFICER]);
  const complaint = await findAccessibleComplaint(req.params.id, req.user);
  if (!complaint.assignedOfficer || complaint.assignedOfficer.toString() !== req.user._id.toString()) {
    throw authorizationError(404, "Complaint not found");
  }
  if (["closed", "rejected"].includes(complaint.status)) {
    throw authorizationError(409, "Closed or rejected complaints cannot receive resolution proof");
  }
  return next();
});

exports.addResolutionProof = asyncRoute(async (req, res) => {
  requireRole(req.user, [ROLES.FIELD_OFFICER]);
  requireBody(req.body);
  const complaint = await findAccessibleComplaint(req.params.id, req.user);
  if (!complaint.assignedOfficer || complaint.assignedOfficer.toString() !== req.user._id.toString()) {
    throw authorizationError(404, "Complaint not found");
  }
  if (["closed", "rejected"].includes(complaint.status)) {
    throw authorizationError(409, "Closed or rejected complaints cannot receive resolution proof");
  }
  if (!req.file) throw authorizationError(400, "A proof image is required in the proof field");
  const note = optionalText(req.body.note, "note", 2000);
  const asset = await cloudinary.uploadBuffer(req.file.buffer, "civic-resolve/resolution-proof");
  const now = new Date();
  const entry = eventEntry({
    oldStatus: complaint.status,
    newStatus: complaint.status,
    changedBy: req.user._id,
    remarks: note || "Resolution proof uploaded",
    eventType: "resolution_proof_uploaded",
    metadata: {
      imageUrl: asset.secure_url,
      publicId: asset.public_id,
      format: asset.format,
      bytes: asset.bytes
    },
    changedAt: now
  });

  let updated;
  try {
    updated = await Complaint.findOneAndUpdate(
      {
        ...complaintQuery(req.user, req.params.id),
        status: complaint.status,
        assignedOfficer: req.user._id
      },
      {
        $set: {
          resolutionProof: {
            imageUrl: asset.secure_url,
            note,
            uploadedBy: req.user._id,
            uploadedAt: now,
            publicId: asset.public_id,
            format: asset.format,
            bytes: asset.bytes
          }
        },
        $push: { statusHistory: entry }
      },
      { new: true, runValidators: true }
    );
  } catch (error) {
    await cloudinary.deleteAssets([asset]);
    throw error;
  }
  if (!updated) {
    await cloudinary.deleteAssets([asset]);
    throw authorizationError(409, "Complaint changed while proof was being uploaded");
  }

  await saveHistory(updated._id, entry);
  await notificationService.notifyStatusUpdated({
    complaint: updated,
    recipientUserIds: [updated.reportedBy],
    status: "resolution proof uploaded",
    eventId: lastHistoryEventId(updated)
  });
  return res.status(201).json({ success: true, complaint: updated });
});

exports.rateResolvedComplaint = asyncRoute(async (req, res) => {
  requireRole(req.user, [ROLES.CITIZEN]);
  requireBody(req.body);
  const score = req.body.score;
  if (!Number.isInteger(score) || score < 1 || score > 5) {
    throw authorizationError(400, "score must be an integer from 1 to 5");
  }
  const feedback = optionalText(req.body.feedback, "feedback", 2000);
  const filter = complaintQuery(req.user, req.params.id);
  const accessible = await Complaint.findOne(filter).select("_id status");
  if (!accessible) throw authorizationError(404, "Complaint not found");
  if (accessible.status !== "resolved") {
    throw authorizationError(409, "Only resolved complaints can be rated");
  }

  const now = new Date();
  const entry = eventEntry({
    oldStatus: "resolved",
    newStatus: "resolved",
    changedBy: req.user._id,
    remarks: feedback,
    eventType: "citizen_rated",
    metadata: { score },
    changedAt: now
  });
  const updated = await Complaint.findOneAndUpdate(
    { ...filter, status: "resolved", "citizenRating.score": null },
    {
      $set: {
        "citizenRating.score": score,
        "citizenRating.feedback": feedback || null,
        "citizenRating.ratedAt": now
      },
      $push: { statusHistory: entry }
    },
    { new: true, runValidators: true }
  );
  if (!updated) throw authorizationError(409, "This complaint has already been rated or is no longer resolved");
  await saveHistory(updated._id, entry);
  return res.status(201).json({ success: true, complaint: updated });
});
