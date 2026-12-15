const Department = require("../models/Department");
const User = require("../models/User");
const { authorizationError, requireObjectId } = require("../services/authorizationService");
const { ROLES } = require("../config/auth");

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function text(value, field, maxLength, required) {
  if (value === undefined && !required) return undefined;
  if (typeof value !== "string" || (required && !value.trim()) || value.trim().length > maxLength) {
    throw authorizationError(400, `${field} is invalid`);
  }
  return value.trim();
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

async function validateOfficer(value, field) {
  if (value === null) return null;
  const officerId = requireObjectId(value, field);
  const officer = await User.findOne({
    _id: officerId,
    role: ROLES.FIELD_OFFICER,
    isActive: true
  }).select("_id");
  if (!officer) throw authorizationError(400, `${field} must identify an active field officer`);
  return officer._id;
}

async function validateEscalationChain(value) {
  if (!Array.isArray(value) || value.length > 20) {
    throw authorizationError(400, "escalationChain must be an array of at most 20 entries");
  }
  const seenLevels = new Set();
  const chain = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw authorizationError(400, "Each escalation entry must contain an officer and level");
    }
    const level = Number(entry.level);
    if (!Number.isInteger(level) || level < 1 || seenLevels.has(level)) {
      throw authorizationError(400, "Escalation levels must be unique positive integers");
    }
    seenLevels.add(level);
    const officer = await validateOfficer(entry.officer, "escalation officer ID");
    if (!officer) throw authorizationError(400, "An escalation officer is required");
    chain.push({ officer, level });
  }
  return chain.sort((left, right) => left.level - right.level);
}

exports.listDepartments = asyncRoute(async (req, res) => {
  requireRole(req.user, Object.values(ROLES));
  const isSuperAdmin = roleOf(req.user) === ROLES.SUPER_ADMIN;
  const query = isSuperAdmin ? {} : { isActive: true };
  let departments = Department.find(query).sort({ name: 1 });
  if (!isSuperAdmin) departments = departments.select("name description categories ward isActive");
  return res.status(200).json({ success: true, departments: await departments });
});

exports.getDepartment = asyncRoute(async (req, res) => {
  requireRole(req.user, Object.values(ROLES));
  const id = requireObjectId(req.params.id, "department ID");
  const isSuperAdmin = roleOf(req.user) === ROLES.SUPER_ADMIN;
  const query = isSuperAdmin ? { _id: id } : { _id: id, isActive: true };
  let department = Department.findOne(query);
  if (!isSuperAdmin) department = department.select("name description categories ward isActive");
  department = await department;
  if (!department) throw authorizationError(404, "Department not found");
  return res.status(200).json({ success: true, department });
});

exports.createDepartment = asyncRoute(async (req, res) => {
  requireRole(req.user, [ROLES.SUPER_ADMIN]);
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw authorizationError(400, "A JSON request body is required");
  }
  const categories = body.categories === undefined ? [] : body.categories;
  if (!Array.isArray(categories) || categories.length > 100) {
    throw authorizationError(400, "categories must be an array of at most 100 values");
  }
  const normalizedCategories = categories.map(category => text(category, "category", 100, true));
  const headOfficer = body.headOfficer === undefined || body.headOfficer === null
    ? null
    : await validateOfficer(body.headOfficer, "headOfficer");
  const escalationChain = body.escalationChain === undefined
    ? []
    : await validateEscalationChain(body.escalationChain);

  const department = await Department.create({
    name: text(body.name, "name", 150, true),
    description: text(body.description || "", "description", 2000, false) || "",
    categories: normalizedCategories,
    ward: text(body.ward, "ward", 100, true),
    headOfficer,
    escalationChain
  });
  return res.status(201).json({ success: true, department });
});

exports.updateDepartment = asyncRoute(async (req, res) => {
  requireRole(req.user, [ROLES.SUPER_ADMIN]);
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw authorizationError(400, "A JSON request body is required");
  }
  const id = requireObjectId(req.params.id, "department ID");
  const department = await Department.findById(id);
  if (!department) throw authorizationError(404, "Department not found");

  if (body.name !== undefined) department.name = text(body.name, "name", 150, true);
  if (body.description !== undefined) {
    department.description = text(body.description, "description", 2000, false);
  }
  if (body.ward !== undefined) department.ward = text(body.ward, "ward", 100, true);
  if (body.categories !== undefined) {
    if (!Array.isArray(body.categories) || body.categories.length > 100) {
      throw authorizationError(400, "categories must be an array of at most 100 values");
    }
    department.categories = body.categories.map(category => text(category, "category", 100, true));
  }
  if (body.headOfficer !== undefined) {
    department.headOfficer = body.headOfficer === null
      ? null
      : await validateOfficer(body.headOfficer, "headOfficer");
  }
  if (body.escalationChain !== undefined) {
    department.escalationChain = await validateEscalationChain(body.escalationChain);
  }
  if (body.isActive !== undefined) {
    if (typeof body.isActive !== "boolean") throw authorizationError(400, "isActive must be a boolean");
    department.isActive = body.isActive;
  }
  await department.save();
  return res.status(200).json({ success: true, department });
});