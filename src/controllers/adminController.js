const crypto = require("crypto");
const mongoose = require("mongoose");
const User = require("../models/User");
const Ward = require("../models/Ward");
const Department = require("../models/Department");
const SLARule = require("../models/SLARule");
const Complaint = require("../models/Complaint");
const RefreshSession = require("../models/RefreshSession");
const escalationService = require("../services/escalationService");
const { notifyStaffAccountCreated } = require("../services/notificationService");
const {
  authorizationError,
  complaintScope,
  requireObjectId
} = require("../services/authorizationService");
const { ROLES } = require("../config/auth");

const ADMIN_ROLES = [ROLES.FIELD_OFFICER, ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN];
const STAFF_ROLES = [ROLES.FIELD_OFFICER, ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN];
const WARD_STAFF_ROLES = [ROLES.FIELD_OFFICER, ROLES.WARD_ADMIN];
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PRIORITIES = ["low", "medium", "high", "critical"];

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function roleOf(user) {
  return typeof user.role === "string" ? user.role.toUpperCase() : "";
}

function requireRole(user, allowedRoles) {
  if (!user) throw authorizationError(401, "Authentication required");
  if (!allowedRoles.includes(roleOf(user))) {
    throw authorizationError(403, "You are not authorized to perform this action");
  }
}

function requireBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw authorizationError(400, "A JSON request body is required");
  }
}

function requiredText(value, field, maxLength) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) {
    throw authorizationError(400, `${field} is invalid`);
  }
  return value.trim();
}

function safeUser(user) {
  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    phone: user.phone,
    role: roleOf(user),
    wardId: user.wardId ? user.wardId.toString() : null,
    departmentId: user.department ? user.department.toString() : null,
    createdById: user.createdBy ? user.createdBy.toString() : null,
    isActive: user.isActive,
    createdAt: user.createdAt
  };
}

function isObjectId(value) {
  return value instanceof mongoose.Types.ObjectId ||
    (typeof value === "string" && /^[a-f\d]{24}$/i.test(value));
}

function trustedObjectId(value, label) {
  if (!isObjectId(value)) throw authorizationError(403, `Administrator has no valid ${label} assignment`);
  return new mongoose.Types.ObjectId(value);
}

async function validateStaffAssignment(wardValue, departmentValue) {
  const wardId = requireObjectId(wardValue, "ward ID");
  const departmentId = requireObjectId(departmentValue, "department ID");
  const ward = await Ward.findById(wardId).select("wardName wardNumber");
  if (!ward) throw authorizationError(400, "Ward not found");
  const department = await Department.findOne({ _id: departmentId, isActive: true }).select("ward");
  if (!department) throw authorizationError(400, "Active department not found");
  if (typeof department.ward !== "string") {
    throw authorizationError(400, "Department has no valid ward assignment");
  }
  const wardLabels = [ward.wardName, ward.wardNumber]
    .filter(value => typeof value === "string")
    .map(value => value.trim());
  if (!wardLabels.includes(department.ward.trim())) {
    throw authorizationError(400, "Department does not belong to the selected ward");
  }
  return { ward, wardId: ward._id, department, departmentId: department._id };
}

async function staffScope(user) {
  requireRole(user, [ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN]);
  if (roleOf(user) === ROLES.SUPER_ADMIN) {
    return { role: { $in: STAFF_ROLES } };
  }

  const wardId = trustedObjectId(user.wardId, "ward");
  const departmentId = trustedObjectId(user.department, "department");
  await validateStaffAssignment(wardId, departmentId);
  return {
    role: { $in: WARD_STAFF_ROLES },
    wardId,
    department: departmentId
  };
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

exports.listStaff = asyncRoute(async (req, res) => {
  const filter = await staffScope(req.user);
  const actorRole = roleOf(req.user);
  if (req.query.role !== undefined) {
    if (typeof req.query.role !== "string") throw authorizationError(400, "Invalid role filter");
    const role = req.query.role.toUpperCase();
    const allowedRoles = actorRole === ROLES.SUPER_ADMIN ? STAFF_ROLES : WARD_STAFF_ROLES;
    if (!allowedRoles.includes(role)) throw authorizationError(400, "Invalid role filter");
    filter.role = role;
  }
  if (req.query.search !== undefined) {
    if (typeof req.query.search !== "string" || req.query.search.trim().length > 100) {
      throw authorizationError(400, "search must be at most 100 characters");
    }
    const search = req.query.search.trim();
    if (search) {
      const expression = new RegExp(escapeRegex(search), "i");
      filter.$or = [
        { name: expression },
        { email: expression },
        { phone: expression }
      ];
    }
  }

  const page = req.query.page === undefined ? 1 : Number(req.query.page);
  const limit = req.query.limit === undefined ? 20 : Number(req.query.limit);
  const offset = (page - 1) * limit;
  if (
    !Number.isInteger(page) ||
    page < 1 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    !Number.isSafeInteger(offset) ||
    offset > 100000
  ) {
    throw authorizationError(400, "page must be positive and limit must be between 1 and 100");
  }
  const [staff, total] = await Promise.all([
    User.find(filter)
      .select("name email phone role wardId department createdBy isActive createdAt")
      .sort({ createdAt: -1 })
      .skip(offset)
      .limit(limit),
    User.countDocuments(filter)
  ]);
  return res.status(200).json({
    success: true,
    staff: staff.map(safeUser),
    pagination: { page, limit, total }
  });
});

exports.getStaff = asyncRoute(async (req, res) => {
  const filter = await staffScope(req.user);
  const id = requireObjectId(req.params.id, "staff ID");
  const staff = await User.findOne({ _id: id, ...filter })
    .select("name email phone role wardId department createdBy isActive createdAt");
  if (!staff) throw authorizationError(404, "Staff member not found");
  return res.status(200).json({ success: true, staff: safeUser(staff) });
});

exports.createStaff = asyncRoute(async (req, res) => {
  requireRole(req.user, [ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN]);
  requireBody(req.body);
  if (Object.prototype.hasOwnProperty.call(req.body, "password")) {
    throw authorizationError(400, "A password is generated by the server for staff creation");
  }
  const name = requiredText(req.body.name, "name", 100);
  const phone = requiredText(req.body.phone, "phone", 30);
  if (
    typeof req.body.email !== "string" ||
    req.body.email.trim().length > 254 ||
    !EMAIL_PATTERN.test(req.body.email.trim())
  ) {
    throw authorizationError(400, "A valid email address is required");
  }
  const email = req.body.email.trim().toLowerCase();
  const requesterRole = roleOf(req.user);
  let role;
  let wardId;
  let departmentId;

  if (requesterRole === ROLES.WARD_ADMIN) {
    if (req.body.role !== undefined && String(req.body.role).toUpperCase() !== ROLES.FIELD_OFFICER) {
      throw authorizationError(403, "Ward admins may create field officers only");
    }
    const scope = await staffScope(req.user);
    role = ROLES.FIELD_OFFICER;
    wardId = scope.wardId;
    departmentId = scope.department;
    if (req.body.wardId !== undefined && !requireObjectId(req.body.wardId, "ward ID").equals(wardId)) {
      throw authorizationError(403, "Cannot create staff outside your ward");
    }
    if (
      req.body.departmentId !== undefined &&
      !requireObjectId(req.body.departmentId, "department ID").equals(departmentId)
    ) {
      throw authorizationError(403, "Cannot create staff outside your department");
    }
  } else {
    role = typeof req.body.role === "string" ? req.body.role.toUpperCase() : "";
    if (![ROLES.FIELD_OFFICER, ROLES.WARD_ADMIN].includes(role)) {
      throw authorizationError(400, "Super admins may create field officers or ward admins");
    }
    wardId = requireObjectId(req.body.wardId, "ward ID");
    departmentId = requireObjectId(req.body.departmentId, "department ID");
  }

  if (await User.exists({ email })) throw authorizationError(409, "An account with this email already exists");

  const assignment = await validateStaffAssignment(wardId, departmentId);
  const temporaryPassword = crypto.randomBytes(32).toString("hex");
  const staff = await User.create({
    name,
    email,
    phone,
    password: temporaryPassword,
    role,
    wardId: assignment.wardId,
    ward: assignment.ward.wardName,
    department: assignment.departmentId,
    createdBy: req.user._id
  });
  await notifyStaffAccountCreated({ staff });
  return res.status(201).json({
    success: true,
    staff: safeUser(staff),
    temporaryPassword,
    message: "Share this temporary password securely; it is returned only once."
  });
});

exports.updateStaff = asyncRoute(async (req, res) => {
  requireRole(req.user, [ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN]);
  requireBody(req.body);
  const id = requireObjectId(req.params.id, "staff ID");
  const requesterRole = roleOf(req.user);
  const filter = await staffScope(req.user);
  const current = await User.findOne({ _id: id, ...filter });
  if (!current) throw authorizationError(404, "Staff member not found");

  if (requesterRole === ROLES.WARD_ADMIN) {
    for (const field of ["role", "wardId", "departmentId", "department", "password", "isActive", "createdBy"]) {
      if (Object.prototype.hasOwnProperty.call(req.body, field)) {
        throw authorizationError(403, `Ward admins cannot change ${field}`);
      }
    }
  }

  const updates = {};
  if (req.body.name !== undefined) updates.name = requiredText(req.body.name, "name", 100);
  if (req.body.phone !== undefined) updates.phone = requiredText(req.body.phone, "phone", 30);
  if (req.body.email !== undefined) {
    if (
      typeof req.body.email !== "string" ||
      req.body.email.trim().length > 254 ||
      !EMAIL_PATTERN.test(req.body.email.trim())
    ) {
      throw authorizationError(400, "A valid email address is required");
    }
    updates.email = req.body.email.trim().toLowerCase();
  }

  if (requesterRole === ROLES.SUPER_ADMIN) {
    if (req.body.role !== undefined) {
      const role = typeof req.body.role === "string" ? req.body.role.toUpperCase() : "";
      if (![ROLES.FIELD_OFFICER, ROLES.WARD_ADMIN].includes(role)) {
        throw authorizationError(403, "Staff roles may only be Field Officer or Ward Admin");
      }
      updates.role = role;
    }
    const changesAssignment = req.body.wardId !== undefined || req.body.departmentId !== undefined ||
      req.body.role !== undefined;
    if (changesAssignment) {
      const wardValue = req.body.wardId === undefined ? current.wardId : req.body.wardId;
      const departmentValue = req.body.departmentId === undefined
        ? current.department
        : req.body.departmentId;
      const assignment = await validateStaffAssignment(wardValue, departmentValue);
      updates.wardId = assignment.wardId;
      updates.ward = assignment.ward.wardName;
      updates.department = assignment.departmentId;
    }
  }

  if (!Object.keys(updates).length) throw authorizationError(400, "No supported fields were provided");
  const updated = await User.findOneAndUpdate(
    { _id: id, ...filter },
    { $set: updates },
    { new: true, runValidators: true }
  ).select("name email phone role wardId department createdBy isActive createdAt");
  if (!updated) throw authorizationError(404, "Staff member not found");
  return res.status(200).json({ success: true, staff: safeUser(updated) });
});

exports.updateStaffStatus = asyncRoute(async (req, res) => {
  requireRole(req.user, [ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN]);
  requireBody(req.body);
  if (typeof req.body.isActive !== "boolean") {
    throw authorizationError(400, "isActive must be a boolean");
  }
  const id = requireObjectId(req.params.id, "staff ID");
  const filter = await staffScope(req.user);
  const staff = await User.findOneAndUpdate(
    { _id: id, ...filter },
    { $set: { isActive: req.body.isActive } },
    { new: true, runValidators: true }
  ).select("name email phone role wardId department createdBy isActive createdAt");
  if (!staff) throw authorizationError(404, "Staff member not found");

  if (!req.body.isActive) {
    await RefreshSession.updateMany(
      { userId: staff._id, revokedAt: null },
      { $set: { revokedAt: new Date() } }
    );
  }
  return res.status(200).json({ success: true, staff: safeUser(staff) });
});

async function validateWard(wardId) {
  if (wardId === null || wardId === undefined) return null;
  const id = requireObjectId(wardId, "ward ID");
  if (!(await Ward.exists({ _id: id }))) throw authorizationError(400, "Ward not found");
  return id;
}

async function validateDepartment(departmentId, wardId) {
  if (departmentId === null || departmentId === undefined) return null;
  const id = requireObjectId(departmentId, "department ID");
  const department = await Department.findOne({ _id: id, isActive: true }).select("ward");
  if (!department) throw authorizationError(400, "Active department not found");
  if (wardId) {
    const ward = await Ward.findById(wardId).select("wardName wardNumber");
    const allowedLabels = ward
      ? [ward.wardName, ward.wardNumber]
        .filter(value => typeof value === "string")
        .map(value => value.trim())
      : [];
    if (!allowedLabels.includes(department.ward.trim())) {
      throw authorizationError(403, "Department is outside the authorized ward");
    }
  }
  return department._id;
}

function userFilter(req) {
  requireRole(req.user, [ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN]);
  if (roleOf(req.user) === ROLES.SUPER_ADMIN) return { role: { $in: ADMIN_ROLES } };
  const { wardId } = complaintScope(req.user);
  return {
    role: ROLES.FIELD_OFFICER,
    wardId
  };
}

exports.listManagedUsers = asyncRoute(async (req, res) => {
  const filter = userFilter(req);
  if (req.query.role !== undefined) {
    const role = String(req.query.role).toUpperCase();
    if (!ADMIN_ROLES.includes(role)) throw authorizationError(400, "Invalid role filter");
    if (roleOf(req.user) !== ROLES.SUPER_ADMIN && role !== ROLES.FIELD_OFFICER) {
      return res.status(200).json({ success: true, users: [] });
    }
    filter.role = role;
  }
  const users = await User.find(filter)
    .select("name email phone role wardId department isActive createdAt")
    .sort({ name: 1 })
    .limit(500);
  return res.status(200).json({ success: true, users: users.map(safeUser) });
});

exports.getManagedUser = asyncRoute(async (req, res) => {
  const id = requireObjectId(req.params.id, "user ID");
  const user = await User.findOne({ _id: id, ...userFilter(req) })
    .select("name email phone role wardId department isActive createdAt");
  if (!user) throw authorizationError(404, "User not found");
  return res.status(200).json({ success: true, user: safeUser(user) });
});

exports.createManagedUser = asyncRoute(async (req, res) => {
  requireRole(req.user, [ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN]);
  requireBody(req.body);
  const role = typeof req.body.role === "string" ? req.body.role.toUpperCase() : "";
  const requesterRole = roleOf(req.user);
  if (!ADMIN_ROLES.includes(role)) throw authorizationError(400, "A valid administrative role is required");
  if (requesterRole === ROLES.WARD_ADMIN && role !== ROLES.FIELD_OFFICER) {
    throw authorizationError(403, "Ward admins may only create field officers in their own ward");
  }
  if (
    typeof req.body.email !== "string" ||
    req.body.email.trim().length > 254 ||
    !EMAIL_PATTERN.test(req.body.email.trim())
  ) {
    throw authorizationError(400, "A valid email address is required");
  }
  if (typeof req.body.password !== "string" || req.body.password.length < 12 || req.body.password.length > 128) {
    throw authorizationError(400, "Password must be between 12 and 128 characters");
  }

  const wardId = await validateWard(req.body.wardId);
  if (role !== ROLES.SUPER_ADMIN && !wardId) {
    throw authorizationError(400, "A ward is required for this account role");
  }
  if (requesterRole === ROLES.WARD_ADMIN) {
    const requesterWardId = complaintScope(req.user).wardId;
    if (!wardId.equals(requesterWardId)) throw authorizationError(403, "Cannot create staff outside your ward");
  }
  const department = await validateDepartment(
    req.body.departmentId,
    requesterRole === ROLES.WARD_ADMIN ? wardId : null
  );
  const user = await User.create({
    name: requiredText(req.body.name, "name", 100),
    email: req.body.email.trim().toLowerCase(),
    phone: requiredText(req.body.phone, "phone", 30),
    password: req.body.password,
    role,
    wardId,
    department
  });
  await notifyStaffAccountCreated({ staff: user });
  return res.status(201).json({ success: true, user: safeUser(user) });
});

exports.updateManagedUser = asyncRoute(async (req, res) => {
  requireRole(req.user, [ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN]);
  requireBody(req.body);
  const id = requireObjectId(req.params.id, "user ID");
  const requesterRole = roleOf(req.user);
  const targetQuery = { _id: id, ...userFilter(req) };
  const user = await User.findOne(targetQuery);
  if (!user) throw authorizationError(404, "User not found");

  if (requesterRole === ROLES.WARD_ADMIN) {
    for (const protectedField of ["role", "wardId", "departmentId", "department", "password"]) {
      if (Object.prototype.hasOwnProperty.call(req.body, protectedField)) {
        throw authorizationError(403, `Ward admins cannot change ${protectedField}`);
      }
    }
  }

  const updates = {};
  if (req.body.name !== undefined) {
    updates.name = requiredText(req.body.name, "name", 100);
  }
  if (req.body.email !== undefined) {
    if (
      typeof req.body.email !== "string" ||
      req.body.email.trim().length > 254 ||
      !EMAIL_PATTERN.test(req.body.email.trim())
    ) {
      throw authorizationError(400, "A valid email address is required");
    }
    updates.email = req.body.email.trim().toLowerCase();
  }
  if (req.body.phone !== undefined) {
    updates.phone = requiredText(req.body.phone, "phone", 30);
  }
  if (req.body.isActive !== undefined) {
    if (typeof req.body.isActive !== "boolean") throw authorizationError(400, "isActive must be a boolean");
    updates.isActive = req.body.isActive;
  }

  if (requesterRole === ROLES.SUPER_ADMIN) {
    if (req.body.role !== undefined) {
      const role = typeof req.body.role === "string" ? req.body.role.toUpperCase() : "";
      if (!ADMIN_ROLES.includes(role)) throw authorizationError(400, "A valid administrative role is required");
      updates.role = role;
      if (role === ROLES.SUPER_ADMIN && req.body.wardId === undefined) updates.wardId = null;
    }
    if (req.body.wardId !== undefined) {
      updates.wardId = await validateWard(req.body.wardId);
    }
    if (req.body.departmentId !== undefined || req.body.department !== undefined) {
      updates.department = await validateDepartment(req.body.departmentId ?? req.body.department);
    }
  }

  if (!Object.keys(updates).length) throw authorizationError(400, "No supported fields were provided");
  const resultingRole = updates.role || roleOf(user);
  const resultingWardId = Object.prototype.hasOwnProperty.call(updates, "wardId")
    ? updates.wardId
    : user.wardId;
  if (resultingRole !== ROLES.SUPER_ADMIN && !resultingWardId) {
    throw authorizationError(400, "Field officers and ward admins must belong to a ward");
  }
  const updatedUser = await User.findOneAndUpdate(
    targetQuery,
    { $set: updates },
    { new: true, runValidators: true }
  ).select("name email phone role wardId department isActive createdAt");
  if (!updatedUser) throw authorizationError(404, "User not found");
  return res.status(200).json({ success: true, user: safeUser(updatedUser) });
});

const MAX_SLA_HOURS = 24 * 365;
const SLA_INPUT_FIELDS = new Set([
  "category",
  "priority",
  "resolutionHours",
  "escalationIntervalHours",
  "reminderBeforeHours",
  "isActive"
]);

function positiveInteger(value, field, minimum, maximum = MAX_SLA_HOURS) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < minimum || value > maximum) {
    throw authorizationError(400, `${field} must be an integer between ${minimum} and ${maximum}`);
  }
  return value;
}

function validateSlaInput(body, partial, currentRule) {
  const unknownFields = Object.keys(body).filter(field => !SLA_INPUT_FIELDS.has(field));
  if (unknownFields.length) throw authorizationError(400, "Request contains unsupported SLA fields");

  const update = {};
  if (!partial || body.category !== undefined) {
    update.category = requiredText(body.category, "category", 100);
  }
  if (!partial || body.priority !== undefined) {
    const priority = typeof body.priority === "string" ? body.priority.toLowerCase() : "";
    if (!PRIORITIES.includes(priority)) throw authorizationError(400, "Invalid SLA priority");
    update.priority = priority;
  }
  if (!partial || body.resolutionHours !== undefined) {
    update.resolutionHours = positiveInteger(body.resolutionHours, "resolutionHours", 1);
  }
  if (!partial || body.escalationIntervalHours !== undefined) {
    update.escalationIntervalHours = positiveInteger(
      body.escalationIntervalHours,
      "escalationIntervalHours",
      1
    );
  }
  if (body.reminderBeforeHours !== undefined || !partial) {
    const resolutionHours = update.resolutionHours ||
      (currentRule && currentRule.resolutionHours);
    update.reminderBeforeHours = body.reminderBeforeHours === undefined
      ? Math.min(6, resolutionHours)
      : positiveInteger(body.reminderBeforeHours, "reminderBeforeHours", 0);
  }
  if (body.isActive !== undefined) {
    if (typeof body.isActive !== "boolean") throw authorizationError(400, "isActive must be a boolean");
    update.isActive = body.isActive;
  }
  const resolutionHours = update.resolutionHours ||
    (currentRule && currentRule.resolutionHours);
  const reminderBeforeHours = update.reminderBeforeHours !== undefined
    ? update.reminderBeforeHours
    : currentRule && currentRule.reminderBeforeHours;
  if (reminderBeforeHours > resolutionHours) {
    throw authorizationError(400, "reminderBeforeHours cannot exceed resolutionHours");
  }
  return update;
}

async function slaRuleScope(user) {
  const role = roleOf(user);
  if (role === ROLES.SUPER_ADMIN) return {};
  requireRole(user, [ROLES.WARD_ADMIN]);
  const wardId = trustedObjectId(user.wardId, "ward");
  const departmentId = trustedObjectId(user.department, "department");
  const [ward, department] = await Promise.all([
    Ward.findById(wardId).select("wardName wardNumber"),
    Department.findOne({ _id: departmentId, isActive: true }).select("ward categories")
  ]);
  if (!ward || !department) throw authorizationError(403, "Ward admin has no active ward/department assignment");
  const labels = [ward.wardName, ward.wardNumber].map(value => value.trim());
  if (!labels.includes(String(department.ward).trim())) {
    throw authorizationError(403, "Ward admin department is outside the assigned ward");
  }
  return {
    isActive: true,
    category: { $in: department.categories || [] }
  };
}

exports.listSlaRules = asyncRoute(async (req, res) => {
  const filter = await slaRuleScope(req.user);
  if (roleOf(req.user) === ROLES.SUPER_ADMIN && req.query.isActive !== undefined) {
    if (!["true", "false"].includes(req.query.isActive)) {
      throw authorizationError(400, "isActive must be true or false");
    }
    filter.isActive = req.query.isActive === "true";
  }
  const rules = await SLARule.find(filter).sort({ category: 1, priority: 1 });
  return res.status(200).json({ success: true, rules });
});

exports.getSlaRule = asyncRoute(async (req, res) => {
  const id = requireObjectId(req.params.id, "SLA rule ID");
  const filter = await slaRuleScope(req.user);
  const rule = await SLARule.findOne({ _id: id, ...filter });
  if (!rule) throw authorizationError(404, "SLA rule not found");
  return res.status(200).json({ success: true, rule });
});

exports.createSlaRule = asyncRoute(async (req, res) => {
  requireRole(req.user, [ROLES.SUPER_ADMIN]);
  requireBody(req.body);
  const rule = await SLARule.create(validateSlaInput(req.body, false));
  if (rule.isActive) await escalationService.recalculateOpenComplaintsForRule(rule, true);
  return res.status(201).json({ success: true, rule });
});

exports.updateSlaRule = asyncRoute(async (req, res) => {
  requireRole(req.user, [ROLES.SUPER_ADMIN]);
  requireBody(req.body);
  const id = requireObjectId(req.params.id, "SLA rule ID");
  const rule = await SLARule.findById(id);
  if (!rule) throw authorizationError(404, "SLA rule not found");
  const updates = validateSlaInput(req.body, true, rule);
  if (!Object.keys(updates).length) throw authorizationError(400, "No supported fields were provided");

  const identityChanged =
    (updates.category !== undefined && updates.category !== rule.category) ||
    (updates.priority !== undefined && updates.priority !== rule.priority);
  if (identityChanged) {
    if (rule.isActive) {
      throw authorizationError(409, "Deactivate the SLA rule before changing its category or priority");
    }
    if (await Complaint.exists({ category: rule.category, priority: rule.priority })) {
      throw authorizationError(409, "Category and priority cannot change while complaints use this SLA rule");
    }
  }

  const timingChanged =
    (updates.resolutionHours !== undefined && updates.resolutionHours !== rule.resolutionHours) ||
    (updates.reminderBeforeHours !== undefined && updates.reminderBeforeHours !== rule.reminderBeforeHours) ||
    identityChanged ||
    (updates.isActive === true && !rule.isActive);
  Object.assign(rule, updates);
  await rule.save();
  if (timingChanged && rule.isActive) {
    await escalationService.recalculateOpenComplaintsForRule(rule, true);
  }
  return res.status(200).json({ success: true, rule });
});

exports.deleteSlaRule = asyncRoute(async (req, res) => {
  requireRole(req.user, [ROLES.SUPER_ADMIN]);
  const id = requireObjectId(req.params.id, "SLA rule ID");
  const rule = await SLARule.findById(id);
  if (!rule) throw authorizationError(404, "SLA rule not found");
  rule.isActive = false;
  await rule.save();
  return res.status(200).json({ success: true, deactivated: true, rule });
});
