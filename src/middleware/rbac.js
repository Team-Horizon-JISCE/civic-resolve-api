const { ROLES } = require("../config/auth");

function authorizeRoles(...allowedRoles) {
  const permittedRoles = allowedRoles
    .flat()
    .filter(role => typeof role === "string")
    .map(role => role.toUpperCase());

  return (req, res, next) => {
    if (!req.user) {
      const error = new Error("Authentication required");
      error.statusCode = 401;
      return next(error);
    }

    const role = typeof req.user.role === "string" ? req.user.role.toUpperCase() : "";
    if (!Object.values(ROLES).includes(role) || !permittedRoles.includes(role)) {
      const error = new Error("You are not authorized to perform this action");
      error.statusCode = 403;
      return next(error);
    }
    return next();
  };
}

module.exports = authorizeRoles;
module.exports.authorizeRoles = authorizeRoles;