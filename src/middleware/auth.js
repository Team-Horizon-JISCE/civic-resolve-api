const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const RefreshSession = require("../models/RefreshSession");
const User = require("../models/User");
const { ACCESS_COOKIE, getAuthConfig } = require("../config/auth");

module.exports = async (req, res, next) => {
  try {
    const token = req.cookies && req.cookies[ACCESS_COOKIE];
    if (!token) {
      const error = new Error("Authentication required");
      error.statusCode = 401;
      return next(error);
    }

    const { accessSecret } = getAuthConfig();
    let claims;
    try {
      claims = jwt.verify(token, accessSecret, { algorithms: ["HS256"] });
    } catch {
      const error = new Error("Invalid or expired access token");
      error.statusCode = 401;
      return next(error);
    }

    if (
      !claims ||
      claims.tokenUse !== "access" ||
      typeof claims.sub !== "string" ||
      !mongoose.isValidObjectId(claims.sub) ||
      typeof claims.sid !== "string"
    ) {
      const error = new Error("Invalid access token");
      error.statusCode = 401;
      return next(error);
    }

    const session = await RefreshSession.findOne({
      familyId: claims.sid,
      userId: claims.sub,
      revokedAt: null,
      expiresAt: { $gt: new Date() }
    });
    if (!session) {
      const error = new Error("Session expired or revoked");
      error.statusCode = 401;
      return next(error);
    }

    const user = await User.findById(claims.sub);
    if (!user || !user.isActive) {
      const error = new Error("Account is unavailable");
      error.statusCode = 401;
      return next(error);
    }

    req.user = user;
    req.auth = { sessionId: claims.sid };
    return next();
  } catch (error) {
    return next(error);
  }
};