const crypto = require("crypto");
const jwt = require("jsonwebtoken");

const ACCESS_COOKIE = "accessToken";
const REFRESH_COOKIE = "refreshToken";
const ROLES = Object.freeze({
  CITIZEN: "CITIZEN",
  FIELD_OFFICER: "FIELD_OFFICER",
  WARD_ADMIN: "WARD_ADMIN",
  SUPER_ADMIN: "SUPER_ADMIN"
});

function getAuthConfig() {
  const accessSecret = process.env.JWT_ACCESS_SECRET;
  const refreshSecret = process.env.JWT_REFRESH_SECRET;
  const accessTtlSeconds = Number(process.env.JWT_ACCESS_TTL_SECONDS || 900);
  const refreshTtlSeconds = Number(process.env.JWT_REFRESH_TTL_SECONDS || 2592000);
  const sameSite = (process.env.COOKIE_SAME_SITE || "lax").toLowerCase();
  const secureValue = process.env.COOKIE_SECURE;

  if (!accessSecret || accessSecret.length < 32) {
    throw new Error("JWT_ACCESS_SECRET must be at least 32 characters");
  }
  if (!refreshSecret || refreshSecret.length < 32) {
    throw new Error("JWT_REFRESH_SECRET must be at least 32 characters");
  }
  if (accessSecret === refreshSecret) {
    throw new Error("JWT access and refresh secrets must be different");
  }
  if (!Number.isInteger(accessTtlSeconds) || accessTtlSeconds < 1 || accessTtlSeconds > 3600) {
    throw new Error("JWT_ACCESS_TTL_SECONDS must be between 1 and 3600");
  }
  if (!Number.isInteger(refreshTtlSeconds) || refreshTtlSeconds < 1 || refreshTtlSeconds > 31536000) {
    throw new Error("JWT_REFRESH_TTL_SECONDS must be between 1 and 31536000");
  }
  if (!["lax", "strict", "none"].includes(sameSite)) {
    throw new Error("COOKIE_SAME_SITE must be lax, strict, or none");
  }
  if (secureValue && !["true", "false"].includes(secureValue.toLowerCase())) {
    throw new Error("COOKIE_SECURE must be true or false");
  }

  const secure = process.env.NODE_ENV === "production" ||
    (secureValue ? secureValue.toLowerCase() === "true" : false);
  if (sameSite === "none" && !secure) {
    throw new Error("COOKIE_SECURE=true is required when COOKIE_SAME_SITE=none");
  }

  return {
    accessSecret,
    refreshSecret,
    accessTtlSeconds,
    refreshTtlSeconds,
    cookieOptions: {
      httpOnly: true,
      secure,
      sameSite,
      domain: process.env.COOKIE_DOMAIN || undefined
    }
  };
}

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function createTokenPair(user, familyId) {
  const config = getAuthConfig();
  const claims = {
    sub: user._id.toString(),
    sid: familyId,
    role: typeof user.role === "string" ? user.role.toUpperCase() : user.role
  };
  const accessExpiresAt = new Date(Date.now() + config.accessTtlSeconds * 1000);
  const refreshExpiresAt = new Date(Date.now() + config.refreshTtlSeconds * 1000);

  return {
    accessToken: jwt.sign(
      { ...claims, tokenUse: "access", jti: crypto.randomBytes(16).toString("hex") },
      config.accessSecret,
      { algorithm: "HS256", expiresIn: config.accessTtlSeconds }
    ),
    refreshToken: jwt.sign(
      { ...claims, tokenUse: "refresh", jti: crypto.randomBytes(16).toString("hex") },
      config.refreshSecret,
      { algorithm: "HS256", expiresIn: config.refreshTtlSeconds }
    ),
    accessExpiresAt,
    refreshExpiresAt
  };
}

function setAuthCookies(res, tokens) {
  const { cookieOptions } = getAuthConfig();
  res.cookie(ACCESS_COOKIE, tokens.accessToken, {
    ...cookieOptions,
    path: "/",
    expires: tokens.accessExpiresAt
  });
  res.cookie(REFRESH_COOKIE, tokens.refreshToken, {
    ...cookieOptions,
    path: "/api/auth",
    expires: tokens.refreshExpiresAt
  });
}

function clearAuthCookies(res) {
  const { cookieOptions } = getAuthConfig();
  res.clearCookie(ACCESS_COOKIE, { ...cookieOptions, path: "/" });
  res.clearCookie(REFRESH_COOKIE, { ...cookieOptions, path: "/api/auth" });
}

module.exports = {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  ROLES,
  clearAuthCookies,
  createTokenPair,
  getAuthConfig,
  hashToken,
  setAuthCookies
};
