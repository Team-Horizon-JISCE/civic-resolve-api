const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const RefreshSession = require("../models/RefreshSession");
const User = require("../models/User");
const { ROLES, createTokenPair, getAuthConfig, hashToken } = require("../config/auth");

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_PATTERN = /^\+?[\d\s().-]{7,20}$/;
const pendingRefreshes = new Map();

function authError(statusCode, message, code) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

function normalizeRole(role) {
  return typeof role === "string" ? role.toUpperCase() : role;
}

function validateIdentity(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw authError(400, "A JSON request body is required", "INVALID_REQUEST");
  }
  if (typeof input.name !== "string" || input.name.trim().length < 2 || input.name.trim().length > 100) {
    throw authError(400, "Name must be between 2 and 100 characters", "INVALID_REQUEST");
  }
  if (
    typeof input.email !== "string" ||
    input.email.trim().length > 254 ||
    !EMAIL_PATTERN.test(input.email.trim())
  ) {
    throw authError(400, "A valid email address is required", "INVALID_REQUEST");
  }
  const phone = typeof input.phone === "string" ? input.phone.trim() : "";
  const phoneDigits = phone.replace(/\D/g, "").length;
  if (
    !PHONE_PATTERN.test(phone) ||
    phoneDigits < 7 ||
    phoneDigits > 15
  ) {
    throw authError(400, "A valid phone number is required", "INVALID_REQUEST");
  }
  if (typeof input.password !== "string" || input.password.length < 12 || input.password.length > 128) {
    throw authError(400, "Password must be between 12 and 128 characters", "INVALID_REQUEST");
  }
}

function safeUser(user) {
  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    phone: user.phone,
    role: normalizeRole(user.role),
    departmentId: user.department ? user.department.toString() : null,
    wardId: user.wardId ? user.wardId.toString() : null,
    ward: user.ward || null,
    isVerified: user.isVerified,
    isActive: user.isActive,
    createdAt: user.createdAt
  };
}

function verifyToken(token, secret, options) {
  try {
    return jwt.verify(token, secret, { algorithms: ["HS256"], ...options });
  } catch (error) {
    if (
      error instanceof jwt.JsonWebTokenError ||
      error instanceof jwt.TokenExpiredError ||
      error instanceof jwt.NotBeforeError
    ) {
      return null;
    }
    throw error;
  }
}

function validateTokenClaims(claims, tokenUse) {
  return claims &&
    typeof claims === "object" &&
    claims.tokenUse === tokenUse &&
    typeof claims.sub === "string" &&
    mongoose.isValidObjectId(claims.sub) &&
    typeof claims.sid === "string";
}

async function revokeFamily(familyId, userId) {
  await RefreshSession.updateOne(
    { familyId, userId, revokedAt: null },
    { $set: { revokedAt: new Date() } }
  );
}

async function registerCitizen(input) {
  validateIdentity(input);
  if (Object.prototype.hasOwnProperty.call(input, "role")) {
    throw authError(400, "Role cannot be assigned during public registration", "ROLE_NOT_ALLOWED");
  }

  const email = input.email.trim().toLowerCase();
  if (await User.exists({ email })) {
    throw authError(409, "An account with this email already exists", "EMAIL_EXISTS");
  }

  try {
    const user = await User.create({
      name: input.name.trim(),
      email,
      phone: input.phone.trim(),
      password: input.password,
      role: ROLES.CITIZEN
    });
    return safeUser(user);
  } catch (error) {
    if (error.code === 11000 && error.keyPattern && error.keyPattern.email) {
      throw authError(409, "An account with this email already exists", "EMAIL_EXISTS");
    }
    throw error;
  }
}

async function loginUser(input) {
  const email = typeof input?.email === "string" ? input.email.trim().toLowerCase() : "";
  const password = input && input.password;
  if (!EMAIL_PATTERN.test(email) || typeof password !== "string" || !password) {
    throw authError(401, "Invalid email or password", "INVALID_CREDENTIALS");
  }

  const user = await User.findOne({ email }).select("+password");
  if (!user || !user.isActive || !(await user.comparePassword(password))) {
    throw authError(401, "Invalid email or password", "INVALID_CREDENTIALS");
  }

  const familyId = crypto.randomBytes(32).toString("hex");
  const tokens = createTokenPair(user, familyId);
  await RefreshSession.create({
    userId: user._id,
    tokenHash: hashToken(tokens.refreshToken),
    familyId,
    expiresAt: tokens.refreshExpiresAt
  });

  return { user: safeUser(user), ...tokens };
}

async function logoutUser({ refreshToken, accessToken } = {}) {
  const { refreshSecret, accessSecret } = getAuthConfig();
  let claims = refreshToken
    ? verifyToken(refreshToken, refreshSecret, { ignoreExpiration: true })
    : null;

  if (!validateTokenClaims(claims, "refresh") && accessToken) {
    claims = verifyToken(accessToken, accessSecret, { ignoreExpiration: true });
  }

  if (
    validateTokenClaims(claims, "refresh") ||
    validateTokenClaims(claims, "access")
  ) {
    await revokeFamily(claims.sid, new mongoose.Types.ObjectId(claims.sub));
  }
}

async function rotateRefreshToken(refreshToken) {
  if (typeof refreshToken !== "string" || !refreshToken) {
    throw authError(401, "Refresh token is required", "INVALID_REFRESH_TOKEN");
  }

  const { refreshSecret } = getAuthConfig();
  const claims = verifyToken(refreshToken, refreshSecret);
  if (!validateTokenClaims(claims, "refresh")) {
    throw authError(401, "Invalid or expired refresh token", "INVALID_REFRESH_TOKEN");
  }

  const session = await RefreshSession.findOne({
    familyId: claims.sid,
    userId: claims.sub
  }).select("+tokenHash");
  if (!session || session.revokedAt || session.expiresAt <= new Date()) {
    throw authError(401, "Invalid or expired refresh token", "INVALID_REFRESH_TOKEN");
  }

  const currentHash = hashToken(refreshToken);
  if (session.tokenHash !== currentHash) {
    await revokeFamily(session.familyId, session.userId);
    throw authError(401, "Refresh token reuse detected; session revoked", "REFRESH_TOKEN_REUSE");
  }

  const user = await User.findById(claims.sub);
  if (!user || !user.isActive) {
    await revokeFamily(session.familyId, session.userId);
    throw authError(401, "Invalid or expired refresh token", "INVALID_REFRESH_TOKEN");
  }

  const tokens = createTokenPair(user, session.familyId);
  const rotated = await RefreshSession.findOneAndUpdate(
    {
      _id: session._id,
      tokenHash: currentHash,
      revokedAt: null,
      expiresAt: { $gt: new Date() }
    },
    {
      $set: {
        tokenHash: hashToken(tokens.refreshToken),
        expiresAt: tokens.refreshExpiresAt
      }
    },
    { new: true }
  );

  if (!rotated) {
    await revokeFamily(session.familyId, session.userId);
    throw authError(401, "Refresh token reuse detected; session revoked", "REFRESH_TOKEN_REUSE");
  }

  return { user: safeUser(user), ...tokens };
}

async function refreshAccessToken(refreshToken) {
  if (typeof refreshToken !== "string" || !refreshToken) {
    throw authError(401, "Refresh token is required", "INVALID_REFRESH_TOKEN");
  }

  const tokenHash = hashToken(refreshToken);
  const pending = pendingRefreshes.get(tokenHash);
  if (pending) return pending;

  const rotation = rotateRefreshToken(refreshToken);
  pendingRefreshes.set(tokenHash, rotation);
  try {
    return await rotation;
  } finally {
    if (pendingRefreshes.get(tokenHash) === rotation) {
      pendingRefreshes.delete(tokenHash);
    }
  }
}

async function getCurrentUser(userId) {
  if (!mongoose.isValidObjectId(userId)) {
    throw authError(401, "Authentication required", "UNAUTHENTICATED");
  }
  const user = await User.findById(userId);
  if (!user || !user.isActive) {
    throw authError(401, "Authentication required", "UNAUTHENTICATED");
  }
  return safeUser(user);
}

module.exports = {
  ROLES,
  getAuthConfig,
  getCurrentUser,
  loginUser,
  logoutUser,
  refreshAccessToken,
  registerCitizen,
  safeUser
};
