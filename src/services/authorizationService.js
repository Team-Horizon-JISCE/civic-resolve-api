const mongoose = require("mongoose");
const Complaint = require("../models/Complaint");
const { ROLES } = require("../config/auth");

function authorizationError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function requireObjectId(value, label) {
  const isObjectId = value instanceof mongoose.Types.ObjectId;
  const isHexObjectId = typeof value === "string" && /^[a-f\d]{24}$/i.test(value);
  if (!isObjectId && !isHexObjectId) {
    throw authorizationError(400, `A valid ${label} is required`);
  }
  return new mongoose.Types.ObjectId(value);
}

function complaintScope(user) {
  if (!user || !user._id) {
    throw authorizationError(401, "Authentication required");
  }

  const userId = requireObjectId(user._id, "user ID");
  const role = typeof user.role === "string" ? user.role.toUpperCase() : "";

  if (role === ROLES.CITIZEN) return { reportedBy: userId };
  if (role === ROLES.FIELD_OFFICER) return { assignedOfficer: userId };
  if (role === ROLES.WARD_ADMIN) {
    const wardIdIsValid = user.wardId instanceof mongoose.Types.ObjectId ||
      (typeof user.wardId === "string" && /^[a-f\d]{24}$/i.test(user.wardId));
    if (!wardIdIsValid) {
      throw authorizationError(403, "Ward admin has no valid ward assignment");
    }
    return { wardId: new mongoose.Types.ObjectId(user.wardId) };
  }
  if (role === ROLES.SUPER_ADMIN) return {};

  throw authorizationError(403, "You are not authorized to access complaints");
}

function complaintQuery(user, complaintId) {
  return {
    _id: requireObjectId(complaintId, "complaint ID"),
    ...complaintScope(user)
  };
}

async function findAccessibleComplaint(complaintId, user) {
  const complaint = await Complaint.findOne(complaintQuery(user, complaintId));
  if (!complaint) {
    throw authorizationError(404, "Complaint not found");
  }
  return complaint;
}

module.exports = {
  authorizationError,
  complaintQuery,
  complaintScope,
  findAccessibleComplaint,
  requireObjectId
};
