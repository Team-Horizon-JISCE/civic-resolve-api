const { ROLES } = require("../config/auth");

module.exports = (...allowedRoles) => (req, res, next) => {
  if (!req.user) {
    const error = new Error("Authentication required");
    error.statusCode = 401;
    return next(error);
  }

  const role = typeof req.user.role === "string" ? req.user.role.toUpperCase() : "";
  const validRoles = allowedRoles.map(value => String(value).toUpperCase());
  if (!Object.values(ROLES).includes(role) || !validRoles.includes(role)) {
    const error = new Error("You are not authorized to perform this action");
    error.statusCode = 403;
    return next(error);
  }
  return next();
};